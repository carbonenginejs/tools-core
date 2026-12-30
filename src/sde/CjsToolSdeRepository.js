import fs from "node:fs/promises";
import path from "node:path";

import { CjsToolCache } from "../cache/CjsToolCache.js";
import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";
import { CjsToolBuildObservations } from "../build/CjsToolBuildObservations.js";
import { resolveDataRoot } from "../cache/resolveDataRoot.js";
import { CjsToolSde } from "./CjsToolSde.js";
import { BuildDnaIndex, ListDnaHulls, QueryDnaIndex, SplitDna } from "./CjsToolSdeDnaIndex.js";
import { CjsToolSdeArchive, CJS_SDE_PREPARED_TABLES } from "./CjsToolSdeArchive.js";
import { CjsToolSdeDatabase } from "./CjsToolSdeDatabase.js";
import * as utils from "../utils.js";

/** @typedef {import("../internal/CjsToolBuildCache.js").CjsToolBuildCache} CjsToolBuildCache */
/** @typedef {import("../target/CjsToolTarget.js").CjsToolTarget} CjsToolTarget */
/** @typedef {import("./CjsToolSdeDatabase.js").CjsToolSdeTable} CjsToolSdeTable */
/** @typedef {import("./CjsToolSde.js").CjsToolSdeJoin} CjsToolSdeJoin */
/** @typedef {import("./CjsToolSdeDnaIndex.js").CjsToolSdeHull} CjsToolSdeHull */
/** @typedef {import("./CjsToolSdeDnaIndex.js").CjsToolSdeBaseGraphic} CjsToolSdeBaseGraphic */

/**
 * A syntactically valid build, used only to ask the cache for a path and then
 * discard the last two segments. Scanning needs the directory builds live in,
 * and the cache is the only thing that should know its shape.
 */
const PLACEHOLDER_BUILD = "0";

/** Resolves target/build SDE requests to exact cached SQLite databases. */
export class CjsToolSdeRepository
{

    #archive = null;

    #cache = null;

    #dataDirectory = null;

    #open = null;

    #memory = null;

    #preparers = null;

    #targets = null;

    /**
     * Creates a SDE repository sde repository from caller-supplied
     * configuration.
     *
     * @param {object} [options={}] Repository configuration.
     * @param {CjsToolSdeArchive} [options.archive] The Tranquility archive; a new
     *   one when absent.
     * @param {CjsToolCache} [options.cache] Where databases live; a new one when absent.
     * @param {string} [options.dataDirectory] Durable root for SDE build observations.
     * @param {CjsToolTargetRegistry} [options.targets] The targets; a new registry
     *   when absent.
     * @param {CjsToolBuildCache|null} [options.memory=null] Service cache policy for
     *   open sources; a plain Map holds them when absent.
     * @param {boolean} [options.autoPrepare=true] Prepare a missing database on
     *   first request; only `false` disables it.
     * @param {string} [options.version="v1"] The database version token.
     * @param {Object<string, CjsToolSdeArchive>} [options.preparers] Acquisition channels by
     *   target ID, each with `PrepareDatabase` and `HasBuild`; `{ eve: archive }`
     *   when absent.
     * @throws {TypeError} When `cache` is not a `CjsToolCache`, `targets` is not a
     *   `CjsToolTargetRegistry`, or the version token is invalid.
     */
    constructor(options = {})
    {
        this.#archive = options.archive ?? new CjsToolSdeArchive();
        this.#cache = options.cache ?? new CjsToolCache();
        this.#dataDirectory = resolveDataRoot(options.dataDirectory);
        this.#targets = options.targets ?? new CjsToolTargetRegistry();
        this.#memory = options.memory ?? null;
        this.#open = this.#memory ? this.#memory.CreateMap("sde.sources",
            key => key.split(":").slice(0, 2), { close: source => source.Close() }) : new Map();
        // Auto-preparation is the default: the archive is addressable per build,
        // so a missing database is prepared on first request unless explicitly
        // disabled. Only the *latest* channel is a single record; older builds
        // are addressable by number, which is what makes trailing to a specific
        // older build possible at all.
        this.autoPrepare = options.autoPrepare !== false;
        this.version = NormalizeVersion(options.version ?? "v1");
        // Acquisition is selected by target. Provider remains provenance
        // metadata and must never decide which remote or preparer is used.
        // A target absent here can only be answered by a database already
        // prepared on disk, however it was built.
        this.#preparers = new Map(Object.entries(
            options.preparers ?? { eve: this.#archive },
        ));

        if (!(this.#cache instanceof CjsToolCache))
        {
            throw new TypeError("CjsToolSdeRepository cache must be a CjsToolCache");
        }

        if (!(this.#targets instanceof CjsToolTargetRegistry))
        {
            throw new TypeError("CjsToolSdeRepository targets must be a CjsToolTargetRegistry");
        }
    }

    /**
     * Resolves `latest` independently against the SDE channel.
     *
     * The SDE is never guaranteed to match the current remote game build: it
     * moves on its own schedule, usually trailing the resource build but not
     * required to. When the channel is unreachable, `latest` falls back to the
     * newest prepared database on disk rather than failing.
     *
     * The build returned is the one that answers (`#AnsweringBuild`): a build
     * with no SDE resolves to the newest prepared one at or below it, with
     * `source: "newest-prepared-fallback"`.
     *
     * This answers for the SDE alone and is free to lead the resources. Pairing
     * it with a resource build is a separate act, and the side that pairs them
     * is responsible for the rule that the SDE is never the newer of the two.
     * See the build route, which clamps.
     *
     * @param {string|CjsToolTarget|object} targetValue The requested target.
     * @param {string|number} [buildValue="latest"] `latest` or an exact build.
     * @returns {Promise<{target: string, game: string, provider: string, buildRef: string, build: string, releaseDate: string|null, source: string, borrowedFrom: string|null}>}
     *   The frozen resolution: the target that answers, the build that answers,
     *   where it came from, and the target it was borrowed from, if any.
     * @throws {TypeError} When the build reference is invalid.
     * @throws {Error} When the target does not advertise the SDE topic (status
     *   404), or `latest` cannot be resolved and nothing is prepared.
     */
    async ResolveTargetBuild(targetValue, buildValue = "latest")
    {
        const buildRef = NormalizeBuildReference(buildValue);
        const own = await this.#ResolveOwnExport(targetValue, buildRef);

        if (own)
        {
            return own;
        }

        const target = this.#targets.ResolveTopicSource(targetValue, "sde");
        let latest = null;
        let fallback = null;

        if (buildRef === "latest")
        {
            try
            {
                latest = await this.#archive.ResolveLatest();
            }
            catch (error)
            {
                fallback = await this.#NewestPreparedBuild(target);

                if (fallback === null)
                {
                    throw error;
                }
            }
        }

        const build = String(latest?.build ?? fallback ?? utils.normalizeExactBuildNumber(buildRef, {
            message: `Invalid exact SDE build "${buildRef}"`,
        }));

        const requested = this.#targets.RequireTopic(targetValue, "sde");

        // The SDE facet records its own observations. The resource facet does
        // this in CjsToolIndex; the two channels are independent, because the
        // SDE moves on its own schedule and is resolved through a different
        // remote, so an observation of one says nothing about the other.
        //
        // `releaseDate` is upstream's publish time, which is the fact that makes
        // a cadence measurable. Best effort: a read-only data root must not fail
        // a resolution that already succeeded.
        try
        {
            const observations = await CjsToolBuildObservations.read(this.#dataDirectory);

            await observations.Record({
                target: target.id,
                facet: "sde",
                build,
                released: latest?.releaseDate ?? null,
                source: fallback !== null ? "newest-prepared-fallback" : latest?.source ?? "exact-build",
                url: latest?.url ?? null,
            });
        }
        catch
        {
            // Recording is not the caller's business.
        }

        const answering = await this.#AnsweringBuild(target, build, latest !== null);
        const fellBack = fallback !== null || answering !== build;

        return Object.freeze({
            target: target.id,
            game: target.game,
            provider: target.provider,
            buildRef,
            build: answering,
            releaseDate: fellBack ? null : latest?.releaseDate ?? null,
            source: fellBack ? "newest-prepared-fallback" : latest?.source ?? "exact-build",
            // A target answered by another target's SDE says so, so a caller
            // can tell borrowed data from its own. Absent when they are the same.
            borrowedFrom: requested.id === target.id ? null : target.id,
        });
    }

    /**
     * Selects a target's own SDE when it has one, before any borrowing.
     *
     * A target with an acquisition channel always goes through
     * that channel, so nothing here changes for it. A target without one can
     * still have a database on disk under its own target root, prepared by
     * hand. When it does, that database is the answer, because a target
     * declaring another target as its topic source is stating a fallback, not
     * a preference: borrowed data is the least-wrong answer available, never
     * the right one.
     *
     * A pinned build is matched **exactly**, and deliberately does not trail to
     * an older SDE the way an acquired one does. Trailing exists because an
     * acquired SDE moves on a schedule of its own, so the newest one at or
     * below the request is the closest obtainable answer. A manually generated
     * SDE has no such freedom: its data and its build are fixed together, so
     * its build always equals the resource build. Asking for a build either has
     * that SDE or does not, and answering with a different one would pair
     * an SDE with resources it was never generated from.
     *
     * Returns null when the target has an acquisition channel of its own, or
     * when nothing is prepared for it, leaving the caller on the borrowing path.
     *
     * @param {string|CjsToolTarget|object} targetValue The requested target.
     * @param {string} buildRef `latest` or an exact build.
     * @returns {Promise<object|null>} The frozen resolution, shaped as
     *   `ResolveTargetBuild` returns it, with `source` `prepared-export`; or null.
     */
    async #ResolveOwnExport(targetValue, buildRef)
    {
        const requested = this.#targets.RequireTopic(targetValue, "sde");

        if (this.#preparers.has(requested.id))
        {
            return null;
        }

        const build = buildRef === "latest"
            ? await this.#NewestPreparedBuild(requested)
            : await this.#PreparedBuild(requested, utils.normalizeExactBuildNumber(buildRef, {
                message: `Invalid exact SDE build "${buildRef}"`,
            }));

        if (build === null)
        {
            return null;
        }

        return Object.freeze({
            target: requested.id,
            game: requested.game,
            provider: requested.provider,
            buildRef,
            build: String(build),
            releaseDate: null,
            source: "prepared-export",
            borrowedFrom: null,
        });
    }

    /**
     * Opens one cached database, optionally preparing it on first request.
     *
     * One source is held per target, build and version, and concurrent callers
     * share one open. A failed open is not held.
     *
     * @param {string|CjsToolTarget|object} targetValue The requested target.
     * @param {string|number} [buildValue="latest"] `latest` or an exact build.
     * @returns {Promise<CjsToolSdeSource>} The open source for the build that answers.
     * @throws {Error} When the build is not prepared and cannot be (status 404),
     *   or the database's build does not match.
     */
    async OpenTarget(targetValue, buildValue = "latest")
    {
        const resolution = await this.ResolveTargetBuild(targetValue, buildValue);
        const key = `${resolution.target}:${resolution.build}:${this.version}`;

        if (!this.#open.has(key))
        {
            const opening = this.#Open(resolution).catch(error =>
            {
                this.#open.delete(key);
                throw error;
            });

            this.#open.set(key, opening);
        }

        const source = await this.#open.get(key);
        if (this.#memory)
        {
            this.#memory.SetIdentity(this.#open, key, source.target, source.build, "sde");
            if (buildValue === "latest")
            {
                this.#memory.MarkCurrent(source.target, "sde", source.build);
            }
        }
        return source;
    }

    /**
     * Closes every cached database handle.
     *
     * Opens still in flight are awaited; any that failed are skipped.
     *
     * @returns {Promise<void>}
     */
    async Close()
    {
        const sources = await Promise.allSettled(this.#open.values());

        this.#open.clear();

        for (const result of sources)
        {
            if (result.status === "fulfilled")
            {
                await result.value.Close();
            }
        }
    }

    /**
     * Opens the SDE source for one resolved build.
     *
     * Opens the prepared database, adding missing query indexes, or prepares
     * it through the target's own channel. When preparation fails it falls back
     * to the newest prepared build at or below the one asked for.
     *
     * @param {object} resolution The resolution from `ResolveTargetBuild`.
     * @returns {Promise<CjsToolSdeSource>} The open source.
     * @throws {Error} When nothing can be opened or prepared (status 404), or the
     *   database's build does not match the resolution.
     */
    async #Open(resolution)
    {
        const databasePath = this.#cache.GetCustomPath({
            target: resolution.target,
            game: resolution.game,
            provider: resolution.provider,
            build: resolution.build,
            name: "sde",
            version: this.version,
            extension: "sqlite",
        });
        // Only a target with its own channel may be auto-prepared. Without this
        // guard a request for a target with nothing on disk could acquire a
        // different target's archive and write it under the requesting target.
        const preparer = this.#preparers.get(resolution.target) ?? null;
        let database;

        if (await FileExists(databasePath))
        {
            try
            {
                database = await CjsToolSdeDatabase.open(databasePath);

                // A database prepared before the locality indexes existed gains
                // them here, once, rather than by being thrown away and
                // re-downloaded. Checked through the open read-only handle so
                // the common case — already indexed — costs one catalog query
                // and never opens the file for writing at all.
                if (!database.HasQueryIndexes())
                {
                    const upgrade = CjsToolSdeDatabase.upgradeQueryIndexes(databasePath);

                    if (upgrade.error)
                    {
                        this.onWarning?.(
                            `SDE query indexes not created for ${databasePath}: `
                            + `${upgrade.error.message} — map queries will scan`
                        );
                    }
                }
            }
            catch (error)
            {
                if (!this.autoPrepare || !preparer)
                {
                    throw error;
                }

                database = await preparer.PrepareDatabase({
                    build: resolution.build,
                    releaseDate: resolution.releaseDate,
                    databasePath,
                });
            }
        }
        else if (this.autoPrepare && preparer)
        {
            try
            {
                database = await preparer.PrepareDatabase({
                    build: resolution.build,
                    releaseDate: resolution.releaseDate,
                    databasePath,
                });
            }
            catch (error)
            {
                // A stale SDE is the expected steady state between releases:
                // when the requested SDE cannot be acquired, answer from
                // the newest prepared database at or below it instead of
                // failing. The returned source reports the build that actually
                // answered. Bounded by the request, so the pair can only ever
                // be stale, never ahead of the resources it will be used with.
                const fallback = await this.#NewestPreparedBuild(
                    resolution,
                    resolution.build,
                );

                if (fallback === null || fallback === resolution.build)
                {
                    throw error;
                }

                return this.#Open(Object.freeze({
                    ...resolution,
                    build: fallback,
                    requestedBuild: resolution.build,
                    source: "newest-prepared-fallback",
                }));
            }
        }
        else
        {
            const error = new Error(
                preparer
                    ? `EVE SDE build ${resolution.build} is not prepared; run cjs-sde-prepare`
                    : `No ${resolution.target} SDE is prepared for build ${resolution.build}; `
                        + `${resolution.target} has no acquisition channel, so one must be `
                        + "generated and placed on disk",
            );

            error.statusCode = 404;
            throw error;
        }

        try
        {
            const metadata = await database.GetMetadata();

            if (String(metadata.build) !== resolution.build)
            {
                throw new Error(
                    `SDE database build mismatch: expected ${resolution.build}, `
                    + `received ${metadata.build}`,
                );
            }

            return new CjsToolSdeSource(database, resolution);
        }
        catch (error)
        {
            await database.Close();
            throw error;
        }
    }

    /**
     * The build whose SDE answers a request for `build`: its own when it is
     * prepared, or can be prepared on the first request; otherwise the newest
     * prepared one at or below it. A build with neither stays as asked, and
     * opening it reports why.
     *
     * @param {CjsToolTarget} target The target supplying the SDE.
     * @param {string} build The exact build asked for.
     * @param {boolean} isPublished Whether the channel's latest record named it.
     * @returns {Promise<string>} The build that answers.
     */
    async #AnsweringBuild(target, build, isPublished)
    {
        const preparer = this.#preparers.get(target.id);

        // A target without a channel never trails (see #ResolveOwnExport).
        if (preparer === undefined) return build;
        if (await this.#PreparedBuild(target, build) !== null) return build;
        if (this.autoPrepare && (isPublished || await CanAcquire(preparer, build))) return build;

        return await this.#NewestPreparedBuild(target, build) ?? build;
    }

    /**
     * Returns one exact build when its database is prepared on disk, or null.
     *
     * The exact-match counterpart to the newest-prepared search, for a manually
     * generated SDE whose build is fixed by the data it was built from. Does
     * not scan and does not trail.
     *
     * @param {CjsToolTarget|object} identity A target, or a resolution, giving
     *   the target, game and provider.
     * @param {string|number} build The exact build.
     * @returns {Promise<string|null>} The build, or null when it is not on disk.
     */
    async #PreparedBuild(identity, build)
    {
        const databasePath = this.#cache.GetCustomPath({
            target: identity.target ?? identity.id,
            game: identity.game,
            provider: identity.provider,
            build,
            name: "sde",
            version: this.version,
            extension: "sqlite",
        });

        return await FileExists(databasePath) ? String(build) : null;
    }

    /**
     * Finds the newest prepared database, optionally no newer than one build.
     *
     * The ceiling is what makes a fallback safe rather than merely available.
     * An SDE describes the types, skins, and graphics that exist as of its own
     * build, so one taken from *ahead* of the resources it is paired with names
     * things the resource index cannot provide — a lookup resolves and then the
     * model behind it 404s, which reads as a broken resource rather than a
     * mismatched pair. Trailing is the safe direction: an older SDE can only
     * omit things, never invent them.
     *
     * So a pinned build passes itself as the ceiling and gets the closest SDE
     * at or below it. Only `latest` asks without one, because there is
     * nothing above it to be wrong about.
     *
     * @param {CjsToolTarget|object} identity A target, or a resolution, giving
     *   the target, game and provider.
     * @param {string|number|null} [maxBuild=null] The newest build allowed, or null
     *   for no ceiling.
     * @returns {Promise<string|null>} The newest prepared build, or null when there
     *   is none.
     */
    async #NewestPreparedBuild(identity, maxBuild = null)
    {
        // Derived from the cache rather than rebuilt here. This directory was
        // spelled out a second time and drifted the moment the layout changed
        // to target; asking the cache for a path inside it
        // keeps one owner for the shape.
        const buildsDirectory = path.dirname(path.dirname(this.#cache.GetCustomPath({
            ...identity,
            target: identity.target ?? identity.id,
            build: PLACEHOLDER_BUILD,
            name: "sde",
            version: this.version,
            extension: "sqlite",
        })));
        let names;

        try
        {
            names = await fs.readdir(buildsDirectory);
        }
        catch (error)
        {
            if (error?.code === "ENOENT")
            {
                return null;
            }

            throw error;
        }

        const ceiling = maxBuild === null ? null : Number(maxBuild);
        const builds = names
            .filter(name => utils.isExactBuild(name))
            .filter(name => ceiling === null || Number(name) <= ceiling)
            .sort((left, right) => Number(right) - Number(left));

        for (const build of builds)
        {
            const databasePath = path.join(
                buildsDirectory,
                build,
                `sde_${this.version}.sqlite`,
            );

            if (await FileExists(databasePath))
            {
                return build;
            }
        }

        return null;
    }

}

/** Whether a build's SDE can be acquired now; a channel that cannot be reached gives nothing. */
async function CanAcquire(preparer, build)
{
    try
    {
        return await preparer.HasBuild(build);
    }
    catch
    {
        return false;
    }
}

/** Open exact-build SDE source used by service and direct callers. */
export class CjsToolSdeSource
{

    #database = null;

    #identity = null;

    #dnaIndex = null;

    /**
     * Creates a SDE repository sde source from caller-supplied configuration.
     *
     * The resolution's fields are copied onto the source, which is then frozen.
     *
     * @param {CjsToolSdeDatabase} database The open database.
     * @param {object} resolution The resolution it answers, from
     *   `CjsToolSdeRepository.ResolveTargetBuild`.
     */
    constructor(database, resolution)
    {
        this.#database = database;
        this.#identity = null;
        Object.assign(this, resolution);
        Object.freeze(this);
    }

    /**
     * Describes exact provenance and every available table.
     *
     * @returns {Promise<object>} The database's description, with this source's
     *   `target`, `game`, `provider`, `buildRef` and `build`.
     */
    async Describe()
    {
        const description = await this.#database.Describe();

        return Object.freeze({
            ...description,
            target: this.target,
            game: this.game,
            provider: this.provider,
            buildRef: this.buildRef,
            build: this.build,
        });
    }

    /**
     * Returns a minimal wrapper over one official table.
     *
     * @param {string} name The table name.
     * @returns {CjsToolSdeTable} The wrapper.
     * @throws {TypeError} When the name is not a valid table name.
     */
    Table(name)
    {
        return this.#database.Table(name);
    }

    /**
     * Loads English-only tables for specialized in-memory helpers.
     *
     * DNA and generated website libraries do not need other translations.
     * Direct Table queries retain them for localisation matching and inspection.
     *
     * @param {Array<string>} names Table names.
     * @returns {Promise<object>} `build`, plus each table as records keyed by
     *   record ID.
     * @throws {TypeError} When no names are given or a name is invalid.
     */
    async LoadTables(names)
    {
        return this.#database.LoadTables(names, { englishOnly: true });
    }

    /**
     * Where this source's database sits, for readers of its derived artifacts.
     *
     * Exposed as a path rather than a handle deliberately: a derivation is a
     * file beside the database, and a consumer that wanted the database itself
     * should be going through `Table` and `LoadTables` instead of reopening it.
     *
     * @returns {string} The resolved database file path.
     */
    DatabaseFile()
    {
        return this.#database.filePath;
    }

    /**
     * Resolves a type, graphic, skin, or name through the prepared identity view.
     *
     * @param {object|string|number|bigint} selection What to resolve; see
     *   `CjsToolSde.Resolve`.
     * @returns {Promise<CjsToolSdeJoin>} The frozen join `CjsToolSde.Resolve` returns.
     * @throws {Error} As `CjsToolSde.Resolve` does.
     */
    async Resolve(selection)
    {
        return (await this.#GetIdentity()).Resolve(selection);
    }

    /**
     * Returns every exact name candidate from the prepared identity view.
     *
     * @param {string|object} name The name, or a dictionary of names by language.
     * @returns {Promise<Array<{kind: string, typeID: string|null, skinID: string|null}>>}
     *   The candidates `CjsToolSde.LookupName` returns.
     * @throws {TypeError} When the name is empty.
     */
    async LookupName(name)
    {
        return (await this.#GetIdentity()).LookupName(name);
    }

    /**
     * Returns punctuation-normalized name candidates from the identity view.
     *
     * @param {string|object} name The name, or a dictionary of names by language.
     * @returns {Promise<Array<{kind: string, typeID: string|null, skinID: string|null}>>}
     *   The candidates `CjsToolSde.SearchName` returns.
     * @throws {TypeError} When the name is empty.
     */
    async SearchName(name)
    {
        return (await this.#GetIdentity()).SearchName(name);
    }

    /**
     * Answers a DNA, or any part of one, with the hulls and skins that produce
     * it.
     *
     * The index is built once per open source and kept, like the identity view
     * it is derived from: it is a pure function of tables that cannot change
     * while this source is open, and rebuilding it per request would be one
     * pass over seven thousand skins for an answer that is already known.
     *
     * @param {string} query A DNA, part of one, or a fragment of any segment.
     * @param {object} [options={}] Query options; see `QueryDnaIndex`.
     * @param {number|string} [options.limit=40] Most matches to return, at most 500.
     * @returns {Promise<object>} The answer `QueryDnaIndex` gives.
     */
    async QueryDna(query, options = {})
    {
        this.#dnaIndex ??= this.#GetIdentity().then(BuildDnaIndex);

        return QueryDnaIndex(await this.#dnaIndex, query, options);
    }

    /**
     * Answers a DNA with the type, and the skin when it has one, that it
     * belongs to.
     *
     * The first exact match wins. Failing that, the first exact match for the
     * DNA's base `hull:faction:race`: a DNA carrying a clause the index does not
     * model matches nothing whole, and its base still names the hull. The
     * answer is the record `Resolve` gives for the matched type and skin.
     *
     * @param {string} dna - a SOF DNA
     * @returns {Promise<CjsToolSdeJoin|null>} the resolved record, or null when neither the
     *     DNA nor its base matches: the type is not known
     */
    async IdentifyDna(dna)
    {
        const match = (await this.QueryDna(dna)).matches.find(entry => entry.exact)
            ?? (await this.QueryDna(SplitDna(dna).base)).matches.find(entry => entry.exact);

        if (!match) return null;

        return this.Resolve({ typeID: match.typeID, skinID: match.skinID });
    }

    /**
     * Every hull this source can draw, named.
     *
     * The same index the search uses, listed rather than matched: a browser
     * wants the whole set once, not a page per query. Built off the identity
     * view as well, because the names live on the types and the index carries
     * identity rather than text.
     *
     * @returns {Promise<{total: number, hulls: Array<CjsToolSdeHull>, graphics: Object<string, CjsToolSdeBaseGraphic>}>} Every
     *   type with a hull graphic, and the graphic for each base among them.
     */
    async ListHulls()
    {
        this.#dnaIndex ??= this.#GetIdentity().then(BuildDnaIndex);

        return ListDnaHulls(await this.#dnaIndex, await this.#GetIdentity());
    }

    /**
     * Closes this source's database handle.
     *
     * @returns {Promise<void>}
     */
    async Close()
    {
        await this.#database.Close();
    }

    /**
     * Returns the identity value selected from current SDE repository state.
     *
     * Built once per source from the prepared tables, English only.
     *
     * @returns {Promise<CjsToolSde>} The identity view.
     */
    async #GetIdentity()
    {
        if (!this.#identity)
        {
            this.#identity = this.LoadTables(CJS_SDE_PREPARED_TABLES)
                .then(tables => new CjsToolSde(tables));
        }

        return this.#identity;
    }

}

async function FileExists(filePath)
{
    try
    {
        await fs.access(filePath);
        return true;
    }
    catch (error)
    {
        if (error?.code === "ENOENT")
        {
            return false;
        }

        throw error;
    }
}

function NormalizeBuildReference(value)
{
    const build = String(value ?? "").trim().toLowerCase();

    if (build === "latest" || utils.isExactBuild(build))
    {
        return build;
    }

    throw new TypeError(`Invalid SDE build reference "${value}"`);
}

function NormalizeVersion(value)
{
    const version = String(value ?? "").trim().toLowerCase();

    if (!/^[a-z0-9][a-z0-9._-]*$/u.test(version))
    {
        throw new TypeError(`Invalid SDE database version token "${value}"`);
    }

    return version;
}
