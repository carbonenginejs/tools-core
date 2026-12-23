import { performance } from "node:perf_hooks";

/**
 * Coordinates idle expiry and request-safe retirement of service build caches.
 *
 * This is Node service policy for multiple client builds, not a port of Carbon's
 * resource cache. JavaScript garbage collection does not expose deterministic
 * external-owner reference counts, so HTTP handler completion is the explicit
 * safe boundary for closing SQLite handles and retiring dependent composers.
 */
export class CjsToolBuildCache
{
    #maps = [];
    #groups = new Map();
    #current = new Map();
    #active = 0;
    #drained = null;
    #maintenance = null;
    #timer = null;
    #now = null;
    #closed = false;

    /**
     * Creates one service policy; standalone repositories need not opt in.
     *
     * @param {object} [options={}] Expiry and budget settings; every count and
     *   duration must be a positive safe integer.
     * @param {number} [options.idleMs=60000] Idle time before a build that is
     *   not current is retired.
     * @param {number} [options.currentIdleMs=600000] Idle time before a current
     *   build is retired.
     * @param {number} [options.currentBuildsPerTarget=1] Builds per target and
     *   facet remembered as current.
     * @param {number} [options.maximumBuilds=2] Resident build units allowed
     *   before the oldest are retired.
     * @param {number} [options.maximumEntries=64] Entries allowed across every
     *   registered map.
     * @param {number} [options.sweepMs=10000] Expiry timer interval.
     * @param {function(): number} [options.now=() => performance.now()] Clock,
     *   in milliseconds.
     * @throws {TypeError} When a count or duration is not a positive safe
     *   integer.
     */
    constructor({ idleMs = 60000, currentIdleMs = 600000, currentBuildsPerTarget = 1,
        maximumBuilds = 2, maximumEntries = 64, sweepMs = 10000,
        now = () => performance.now() } = {})
    {
        for (const [name, value] of Object.entries({ idleMs, currentIdleMs,
            currentBuildsPerTarget, maximumBuilds, maximumEntries, sweepMs }))
        {
            if (!Number.isSafeInteger(value) || value < 1)
            {
                throw new TypeError(`${name} must be a positive integer`);
            }
        }
        this.idleMs = idleMs;
        this.currentIdleMs = currentIdleMs;
        this.currentBuildsPerTarget = currentBuildsPerTarget;
        this.maximumBuilds = maximumBuilds;
        this.maximumEntries = maximumEntries;
        this.sweepMs = sweepMs;
        this.#now = now;
    }

    /**
     * Registers a Map whose normal deletion never disposes a live owner.
     *
     * The returned map's `get`, `has` and `set` refresh the entry's build as
     * recently used; `delete` and `clear` drop entries without closing them.
     * Only retirement by this cache calls `close`.
     *
     * @template T Value each entry holds; it may be a promise.
     * @param {string} name Name reported in `GetStats`.
     * @param {function(string): Array<string>} identity Maps an entry key to its
     *   `[target, build]` pair.
     * @param {object} [options={}] Ownership options.
     * @param {function(Awaited<T>): (void|Promise<void>)|null} [options.close=null]
     *   Closes an entry's value, after awaiting it, when its build is retired.
     * @param {boolean} [options.dependent=false] Cleared whenever any closable
     *   value is retired, because its values may hold closed ones.
     * @returns {Map<string, T>} The registered map.
     */
    CreateMap(name, identity, { close = null, dependent = false } = {})
    {
        const map = new Map();
        const entries = new Map();
        const descriptor = { name, map, entries, identity, close, dependent };
        this.#maps.push(descriptor);
        const touch = key =>
        {
            if (!Map.prototype.has.call(map, key)) return;
            const pair = entries.get(key) ?? identity(key);
            this.#Touch(pair);
        };
        map.get = key =>
        {
            touch(key);
            return Map.prototype.get.call(map, key);
        };
        map.has = key =>
        {
            touch(key);
            return Map.prototype.has.call(map, key);
        };
        map.set = (key, value) =>
        {
            const pair = entries.get(key) ?? identity(key);
            entries.set(key, pair);
            this.#Touch(pair);
            return Map.prototype.set.call(map, key, value);
        };
        map.delete = key =>
        {
            entries.delete(key);
            return Map.prototype.delete.call(map, key);
        };
        map.clear = () =>
        {
            entries.clear();
            Map.prototype.clear.call(map);
        };
        return map;
    }

    /**
     * Associates a resolved fallback with its actual target/build identity.
     *
     * With a facet, a current build recorded under the entry's previous or
     * requested build is renamed to the actual build. Does nothing for a map
     * this cache did not create or a key it does not hold.
     *
     * @param {Map<string, unknown>} map A map from `CreateMap`.
     * @param {string} key Entry key.
     * @param {string} target Actual target id.
     * @param {string|number} build Actual build.
     * @param {string|null} [facet=null] `resources` or `sde`, whose current
     *   builds follow the change.
     */
    SetIdentity(map, key, target, build, facet = null)
    {
        const descriptor = this.#maps.find(item => item.map === map);
        if (!descriptor || !Map.prototype.has.call(map, key)) return;
        const previous = descriptor.entries.get(key);
        const requested = descriptor.identity(key);
        if (previous)
        {
            for (const currentFacet of facet === null ? [] : [facet])
            {
                const currentKey = JSON.stringify([previous[0], currentFacet]);
                const values = this.#current.get(currentKey);
                if (values && previous[0] === target)
                {
                    this.#current.set(currentKey, [...new Set(values.map(value =>
                        value === String(previous[1]) || value === String(requested[1]) ? String(build) : value))]);
                }
            }
        }
        descriptor.entries.set(key, [target, String(build)]);
        this.#Touch([target, String(build)]);
    }

    /**
     * Remembers resources and SDE independently as one current target pair.
     *
     * The build moves to the front of the target's current list for the facet,
     * which keeps at most `currentBuildsPerTarget` builds.
     *
     * @param {string} target Target id.
     * @param {string} facet `resources` or `sde`.
     * @param {string|number} build Build now current.
     */
    MarkCurrent(target, facet, build)
    {
        const key = JSON.stringify([target, facet]);
        const values = this.#current.get(key) ?? [];
        const value = String(build);
        this.#current.set(key, [value, ...values.filter(item => item !== value)]
            .slice(0, this.currentBuildsPerTarget));
    }

    /**
     * Protects the complete handler, including asynchronous source adoption.
     *
     * No retirement runs while an operation is active. When none is active, a
     * new operation waits for a sweep in progress. Afterwards, a sweep starts
     * if the budgets are exceeded.
     *
     * @template T
     * @param {function(): (T|Promise<T>)} operation The handler to run.
     * @returns {Promise<T>} The operation's result.
     * @throws {Error} When the cache is closed.
     */
    async Run(operation)
    {
        // A queued sweep must not put unrelated requests behind a slow fetch.
        // Once active handlers drain, the barrier excludes new owners until
        // retirement completes. While they are still active, handles stay open.
        while (this.#maintenance && this.#active === 0) await this.#maintenance;
        if (this.#closed) throw new Error("Build cache is closed");
        this.#active++;
        try
        {
            return await operation();
        }
        finally
        {
            this.#active--;
            if (this.#active === 0 && this.#drained) this.#drained();
            // Count limits are a backstop after expiry, including under steady traffic.
            if (!this.#maintenance && this.#OverBudget())
            {
                void this.Sweep().catch(error => process.emitWarning(error));
            }
        }
    }

    /**
     * Starts the service's single unref'd expiry timer.
     *
     * Every `sweepMs` the timer runs `Sweep`; a failure is emitted as a process
     * warning. Calling it again does nothing.
     */
    Start()
    {
        if (!this.#timer)
        {
            this.#timer = setInterval(() =>
            {
                void this.Sweep().catch(error => process.emitWarning(error));
            }, this.sweepMs);
            this.#timer.unref();
        }
    }

    /**
     * Retires idle groups first, then the oldest groups above total budgets.
     *
     * Waits for active operations to finish first. A sweep already running is
     * shared rather than started again. Once closed, every group is retired.
     *
     * @returns {Promise<void>} Settles when the sweep is done.
     */
    Sweep()
    {
        if (this.#maintenance) return this.#maintenance;
        // Defer work until the barrier is published, so new handlers wait even
        // when the first retirement can complete without yielding.
        const work = Promise.resolve().then(async () =>
        {
            if (this.#active) await new Promise(resolve => { this.#drained = resolve; });
            this.#drained = null;
            this.#PruneGroups();
            const now = this.#now();
            const expired = new Set();
            for (const [key, group] of this.#groups)
            {
                const ttl = this.#IsCurrent(group) ? this.currentIdleMs : this.idleMs;
                if (this.#closed || now - group.lastUsed >= ttl) expired.add(key);
            }
            await this.#Retire(expired);
            while (this.#OverBudget())
            {
                const candidates = new Map();
                for (const [key, group] of this.#groups)
                {
                    const unit = this.#UnitKey(key, group);
                    const candidate = candidates.get(unit) ?? { keys: new Set(), lastUsed: -Infinity };
                    candidate.keys.add(key);
                    candidate.lastUsed = Math.max(candidate.lastUsed, group.lastUsed);
                    candidates.set(unit, candidate);
                }
                let oldest = null;
                for (const candidate of candidates.values())
                {
                    if (!oldest || candidate.lastUsed < oldest.lastUsed) oldest = candidate;
                }
                if (!oldest) break;
                await this.#Retire(oldest.keys);
            }
        });
        this.#maintenance = work.finally(() => { this.#maintenance = null; });
        return this.#maintenance;
    }

    /**
     * Stops the timer, waits for handlers, and closes every retained owner.
     *
     * Later `Run` calls reject.
     *
     * @returns {Promise<void>} Settles when every owner is closed.
     */
    async Close()
    {
        this.#closed = true;
        clearInterval(this.#timer);
        this.#timer = null;
        if (this.#maintenance) await this.#maintenance;
        await this.Sweep();
        this.#current.clear();
    }

    /**
     * Reports reference counts without guessing retained bytes or forcing GC.
     *
     * @returns {{activeRequests: number, builds: number, residentUnits: number, entries: number, owners: Record<string, number>}}
     *   Active operations, tracked builds, resident build units as the budget
     *   counts them, total entries, and entries per registered map name.
     */
    GetStats()
    {
        this.#PruneGroups();
        return {
            activeRequests: this.#active,
            builds: this.#groups.size,
            residentUnits: this.#Units(),
            entries: this.#maps.reduce((sum, item) => sum + item.map.size, 0),
            owners: Object.fromEntries(this.#maps.map(item => [item.name, item.map.size]))
        };
    }

    /**
     * Refreshes one exact owner identity on a successful cache access.
     *
     * @param {Array<string|number>} pair The `[target, build]` identity.
     */
    #Touch([target, build])
    {
        const key = JSON.stringify([target, String(build)]);
        this.#groups.set(key, { target, build: String(build), lastUsed: this.#now() });
    }

    /**
     * Tests whether either current facet still identifies this build.
     *
     * @param {{target: string, build: string}} group A tracked build.
     * @returns {boolean} True when the build is current for resources or SDE.
     */
    #IsCurrent(group)
    {
        return ["resources", "sde"].some(facet =>
            (this.#current.get(JSON.stringify([group.target, facet])) ?? []).includes(group.build));
    }

    /**
     * Counts a current resources/SDE pair once and each pinned build separately.
     *
     * Several values of one closable map that resolve to the same build are
     * each counted, since each may own its own database.
     *
     * @returns {number} Resident build units.
     */
    #Units()
    {
        let units = 0;
        const current = new Map();
        for (const group of this.#groups.values())
        {
            if (!this.#IsCurrent(group))
            {
                units++;
                continue;
            }
            const counts = current.get(group.target) ?? { resources: 0, sde: 0 };
            for (const facet of ["resources", "sde"])
            {
                if ((this.#current.get(JSON.stringify([group.target, facet])) ?? []).includes(group.build))
                {
                    counts[facet]++;
                }
            }
            current.set(group.target, counts);
        }
        for (const counts of current.values()) units += Math.max(counts.resources, counts.sde);
        // Several requested SDE builds may fall back to the same actual build,
        // but each opening can still own a distinct database and decoded tables.
        // Charge these duplicates separately instead of hiding them in one pair.
        let duplicates = 0;
        for (const item of this.#maps)
        {
            if (!item.close) continue;
            const owners = new Map();
            for (const [key, value] of item.map)
            {
                const identity = JSON.stringify(item.entries.get(key));
                const values = owners.get(identity) ?? new Set();
                values.add(value);
                owners.set(identity, values);
            }
            for (const values of owners.values()) duplicates += values.size - 1;
        }
        return units + duplicates;
    }

    /**
     * Keeps current facets of a target together during budget retirement.
     *
     * @param {string} key The group's `[target, build]` JSON key.
     * @param {{target: string, build: string}} group The tracked build.
     * @returns {string} One shared key for every current build of the target,
     *   otherwise the group's own key.
     */
    #UnitKey(key, group)
    {
        return this.#IsCurrent(group) ? JSON.stringify([group.target, "current"]) : key;
    }

    /**
     * Checks the secondary service-wide count limits.
     *
     * @returns {boolean} True when resident units exceed `maximumBuilds` or
     *   entries exceed `maximumEntries`.
     */
    #OverBudget()
    {
        this.#PruneGroups();
        return this.#Units() > this.maximumBuilds
            || this.#maps.reduce((sum, item) => sum + item.map.size, 0) > this.maximumEntries;
    }

    /**
     * Drops bookkeeping for failed loads and ordinary recency deletions.
     *
     * A tracked build is forgotten when no registered map holds an entry for
     * it.
     */
    #PruneGroups()
    {
        const present = new Set();
        for (const item of this.#maps)
        {
            for (const key of item.map.keys()) present.add(JSON.stringify(item.entries.get(key)));
        }
        for (const key of this.#groups.keys()) if (!present.has(key)) this.#groups.delete(key);
    }

    /**
     * Removes every reference before closing selected SDE sources.
     *
     * Entries of the selected builds leave every map; dependent maps are
     * cleared when anything closable leaves; then each distinct value is
     * closed once. A value whose promise rejected is skipped.
     *
     * @param {Set<string>} keys `[target, build]` JSON keys of the builds to
     *   retire.
     * @returns {Promise<void>} Settles when every close has finished.
     * @throws {unknown} The first close failure, after every close has run.
     */
    async #Retire(keys)
    {
        if (!keys.size) return;
        const closing = [];
        for (const item of this.#maps)
        {
            for (const [key, value] of item.map)
            {
                if (!keys.has(JSON.stringify(item.entries.get(key)))) continue;
                item.map.delete(key);
                if (item.close) closing.push({ value, close: item.close });
            }
        }
        if (closing.length)
        {
            // Localisation may retain an English-reference SDE from another
            // target. Invalidate all SDE-dependent composers before any close.
            for (const item of this.#maps) if (item.dependent) item.map.clear();
        }
        this.#PruneGroups();
        const closed = new Set();
        const results = await Promise.allSettled(closing.map(async item =>
        {
            let value;
            try
            {
                value = await item.value;
            }
            catch
            {
                return;
            }
            if (closed.has(value)) return;
            closed.add(value);
            await item.close(value);
        }));
        const failure = results.find(result => result.status === "rejected");
        if (failure) throw failure.reason;
    }
}
