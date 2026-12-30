import fs from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { CjsToolIndexReader } from "./CjsToolIndexReader.js";
import { CjsToolIndexTargetProfileRegistry } from "./CjsToolIndexTargetProfileRegistry.js";
import { CjsToolIndexOverlaySource } from "./CjsToolIndexOverlaySource.js";
import { CjsToolIndexOverlayStore } from "./CjsToolIndexOverlayStore.js";
import { CjsToolIndexGeneratedStore } from "./CjsToolIndexGeneratedStore.js";
import { CjsToolIndexSource } from "./CjsToolIndexSource.js";
import { CjsToolIndexCache } from "./CjsToolIndexCache.js";
import { CjsToolBoundedFetch } from "../internal/CjsToolBoundedFetch.js";
import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";
import { CjsToolBuildPolicy } from "../build/CjsToolBuildPolicy.js";
import { CjsToolBuildObservations } from "../build/CjsToolBuildObservations.js";
import { resolveDataRoot } from "../cache/resolveDataRoot.js";
import * as utils from "../utils.js";
import { fetchWithUserAgent } from "../internal/CjsToolUserAgent.js";

/** @typedef {import("./CjsToolIndexBuildResolver.js").CjsToolIndexBuildReference} CjsToolIndexBuildReference */
/** @typedef {import("./CjsToolIndexGraph.js").CjsToolIndexGraph} CjsToolIndexGraph */
/** @typedef {import("./CjsToolIndexGeneratedStore.js").CjsToolIndexGeneratedInstall} CjsToolIndexGeneratedInstall */

/**
 * One registered target as `CjsToolIndex.ListTargets` lists it: the target's
 * own fields plus its profile's clients.
 *
 * @typedef {object} CjsToolIndexListedTarget
 * @property {string} id Target identifier.
 * @property {string} game Game classification.
 * @property {string} provider Provider id within the game.
 * @property {string|null} client Default client build reference, or null.
 * @property {ReadonlyArray<string>} libraries Library builders audited for the target.
 * @property {ReadonlyArray<string>} topics Public data topics the target serves.
 * @property {ReadonlyArray<{target: string, names: string[]}>} overlaySources Overlay sources by target.
 * @property {Readonly<Object<string, string>>} topicSources Target supplying each advertised topic.
 * @property {Array<{id: string, token: (string|null)}>} clients The profile's clients and their metadata
 *   tokens.
 */

/** Facade for complete indexes and cached remote app/res file retrieval. */
export class CjsToolIndex
{

    #fetch = null;

    #cache = null;

    #dataDirectory = null;

    #indexes = null;

    #generated = null;

    #maxPayloadBytes = 0;

    #overlays = null;

    #requestTimeoutMs = 0;

    #profiles = null;

    #targets = null;

    // Private fields are not affected by Object.freeze, so this can be filled
    // lazily on a frozen instance.
    #policy = null;

    /**
     * Creates the standalone source service with a local cache by default.
     *
     * With a cache, generated index groups are opened from it too.
     *
     * @param {object} [options={}] Service options.
     * @param {CjsToolIndexTargetProfileRegistry} [options.profiles=new CjsToolIndexTargetProfileRegistry()]
     *   Remote acquisition profiles.
     * @param {CjsToolTargetRegistry} [options.targets=new CjsToolTargetRegistry()]
     *   Public targets.
     * @param {typeof fetch} [options.fetch=fetchWithUserAgent] Fetch-compatible
     *   function for every request.
     * @param {CjsToolIndexCache|null} [options.cache=new CjsToolIndexCache()]
     *   Shared cache; null disables caching and generated indexes.
     * @param {string} [options.dataDirectory] Durable root for build observations and policy.
     * @param {CjsToolIndexOverlayStore|null} [options.overlays=null] Persistent
     *   overlay store.
     * @param {number} [options.requestTimeoutMs=30000] Request timeout.
     * @param {number} [options.maxMetadataBytes=65536] Largest build metadata
     *   response accepted.
     * @param {number} [options.maxIndexBytes=67108864] Largest index file
     *   accepted.
     * @param {number} [options.maxPayloadBytes=268435456] Largest payload
     *   accepted.
     * @throws {TypeError} When an option has the wrong type or a limit is not a
     *   positive safe integer.
     */
    constructor({
        profiles = new CjsToolIndexTargetProfileRegistry(),
        targets = new CjsToolTargetRegistry(),
        fetch = fetchWithUserAgent,
        cache = new CjsToolIndexCache(),
        dataDirectory,
        overlays = null,
        requestTimeoutMs = 30000,
        maxMetadataBytes = 64 * 1024,
        maxIndexBytes = 64 * 1024 * 1024,
        maxPayloadBytes = 256 * 1024 * 1024,
    } = {})
    {
        if (typeof fetch !== "function")
        {
            throw new TypeError("CjsToolIndex requires fetch");
        }

        if (cache !== null && !(cache instanceof CjsToolIndexCache))
        {
            throw new TypeError("CjsToolIndex cache must be a CjsToolIndexCache or null");
        }

        if (!(targets instanceof CjsToolTargetRegistry))
        {
            throw new TypeError("CjsToolIndex targets must be a CjsToolTargetRegistry");
        }

        if (!(profiles instanceof CjsToolIndexTargetProfileRegistry))
        {
            throw new TypeError("CjsToolIndex profiles must be a CjsToolIndexTargetProfileRegistry");
        }

        if (overlays !== null && !(overlays instanceof CjsToolIndexOverlayStore))
        {
            throw new TypeError(
                "CjsToolIndex overlays must be a CjsToolIndexOverlayStore or null",
            );
        }

        CjsToolBoundedFetch.normalizeLimit(maxPayloadBytes, "maxPayloadBytes");

        this.#fetch = fetch;
        this.#cache = cache;
        this.#dataDirectory = resolveDataRoot(dataDirectory);
        this.#profiles = profiles;
        this.#targets = targets;
        this.#overlays = overlays;
        this.#generated = cache
            ? new CjsToolIndexGeneratedStore({ cache })
            : null;
        this.#requestTimeoutMs = requestTimeoutMs;
        this.#maxPayloadBytes = maxPayloadBytes;
        this.#indexes = new CjsToolIndexReader({
            profiles,
            fetch,
            cache,
            requestTimeoutMs,
            maxMetadataBytes,
            maxIndexBytes,
        });
        Object.freeze(this);
    }

    /**
     * Resolves a friendly or exact build without opening its file indexes.
     *
     * @param {object} [options={}] Build selection.
     * @param {string} options.target Target id; required.
     * @param {string} [options.game] Expected game; checked, never selects.
     * @param {string} [options.provider] Expected provider; checked, never
     *   selects.
     * @param {string|number} [options.build] Build reference; defaults to the
     *   profile's `defaultBuildRef`.
     * @param {string|number} [options.client] Client; defaults to the public
     *   target's client.
     * @returns {Promise<CjsToolIndexBuildReference>} The exact build.
     * @throws {TypeError} When no target is given.
     * @throws {Error} When the target is unknown, the game or provider does not
     *   match it, or the build cannot be resolved.
     */
    async ResolveBuild(options = {})
    {
        const normalized = this.#NormalizeSourceOptions(options);
        const resolution = await this.#indexes.ResolveBuild(normalized);

        return normalized.target
            ? utils.freezeData({ target: normalized.target, ...resolution })
            : resolution;
    }

    /**
     * Lists public target aliases and their audited library capabilities.
     *
     * Each target also lists its profile's clients with their metadata tokens.
     *
     * @returns {Array<CjsToolIndexListedTarget>} One deep-frozen object per registered target:
     *   the target's own fields plus `clients`, an array of `{ id, token }`.
     */
    ListTargets()
    {
        return this.#targets.List().map(target =>
        {
            // Each target names one default client but a profile may publish
            // several, and a consumer offering a choice has no other way to
            // learn what they are — the alternative is a hardcoded list that
            // silently drifts from this registry.
            //
            // The token rides along because it is not derivable: tranquility's
            // is TQ and singularity's is SISI, and the daily metadata file is
            // `eveclient_<TOKEN>.json`, case sensitive, so `eveclient_tq.json`
            // is a 404. Anything fetching that file needs the token, not the
            // name it was listed under.
            const profile = this.#profiles.Has(target.id)
                ? this.#profiles.Get(target.id)
                : null;

            return utils.freezeData({
                ...target,
                clients: Object.entries(profile?.clients ?? {}).map(([ id, client ]) => ({
                    id,
                    token: client.metadataToken ?? null,
                })),
            });
        });
    }

    /**
     * Everything a target is, addressed by the one key that identifies it.
     *
     * `target` is the identity; `provider` says who controls the data, `game`
     * groups related sources, and a client exists only to produce a build
     * number. Answering by target rather than by `game + provider` removes a
     * pair that is unique today only because it was made so by hand — nothing
     * in the registry enforces it, while a duplicate target id throws.
     *
     * @param {string} target Target id; matched case-insensitively.
     * @returns {Promise<object>} `{ target, provider, game, clients }`, deep-frozen;
     *   `clients` as `ListClients` gives them.
     * @throws {TypeError} When the target is unknown; the error carries `code`
     *   `CJS_TOOL_TARGET_UNKNOWN`.
     */
    async DescribeTarget(target)
    {
        const entry = this.#targets.List().find(candidate => candidate.id === String(target).toLowerCase());

        if (!entry)
        {
            const error = new TypeError(`Unknown target "${target}"`);

            error.code = "CJS_TOOL_TARGET_UNKNOWN";
            throw error;
        }

        const { clients } = await this.ListClients({ target: entry.id });

        return utils.freezeData({
            target: entry.id,
            provider: entry.provider,
            game: entry.game,
            clients,
        });
    }

    /**
     * Lists a target's clients and the build each is currently on.
     *
     * Returns the built-in client profiles available for index acquisition,
     * each resolved to its `latest` build.
     *
     * A client name and `latest` exist to answer "which build" — that is all
     * they are for, and this is the route that asks. Everything downstream
     * should carry the resolved number instead, because a client name means
     * something different tomorrow and an SDE labelled with one cannot be
     * matched to the resources it was built from.
     *
     * **Always an array, whatever the count.** Most targets here have exactly
     * one client — `serenity` and `infinity` — and a
     * shape that collapses to a bare object for those forces every caller to
     * handle two shapes, which is how the single-client case ends up untested.
     *
     * One client failing to resolve does not fail the request. Each entry
     * carries its own `error` instead, because a target is often asked about
     * precisely when one of its clients is unreachable, and an all-or-nothing
     * answer hides the ones that are fine.
     *
     * @param {object} [options={}] Lookup options.
     * @param {string} [options.target] Target id; defaults to the registry's.
     * @returns {Promise<{target: string, game: string, provider: string, clients: Array<{id: string, token: (string|null), build: (string|null), error: (string|null)}>}>}
     *   Target, game/provider metadata, and clients, deep-frozen.
     * @throws {Error} When no profile is registered for the target.
     */
    async ListClients(options = {})
    {
        const profile = this.#profiles.Get(options.target);
        const clients = await Promise.all(
            Object.entries(profile.clients ?? {}).map(async ([ id, client ]) =>
            {
                try
                {
                    const resolved = await this.ResolveBuild({
                        target: profile.target,
                        build: "latest",
                        client: id,
                    });

                    return {
                        id,
                        // Not derivable from the name: tranquility's is TQ and
                        // the metadata file is case sensitive.
                        token: client.metadataToken ?? null,
                        build: resolved?.build ?? null,
                        error: null,
                    };
                }
                catch (error)
                {
                    return { id, token: client.metadataToken ?? null, build: null, error: error.message };
                }
            }),
        );

        return utils.freezeData({
            target: profile.target,
            game: profile.game,
            provider: profile.provider,
            clients,
        });
    }

    /**
     * Resolves a short public target and build without opening file indexes.
     *
     * The answer carries **why** it is that build. An exact build is its own
     * reason and policy is not consulted: the caller named it, and a pin that
     * overrode an explicit request would make an exact build mean "probably".
     * An alias is a question, and the policy answers it.
     *
     * For an alias the upstream build is first recorded in the build
     * observations, best effort; then the build policy may replace it with a
     * pinned or held build.
     *
     * @param {string} targetValue Public target id.
     * @param {string|number} [build="latest"] Exact build, `latest`, or a client
     *   name.
     * @param {object} [options={}] Resolution options.
     * @param {string} [options.client] Client; defaults to the target's.
     * @returns {Promise<CjsToolIndexBuildReference & {reason?: (string|null), observedLatest?: (string|null), policyNote?: string, policySince?: (string|null)}>}
     *   The resolution; for an alias also why that build was chosen, the build
     *   upstream reported, and the policy's note and date when it has one.
     * @throws {Error} When the target is unknown, the build cannot be
     *   resolved, or the build policy file exists but cannot be read.
     */
    async ResolveTargetBuild(targetValue, build = "latest", options = {})
    {
        const target = this.#targets.Get(targetValue);
        const resolution = await this.ResolveBuild(target.CreateIndexOptions({
            build,
            client: options.client ?? target.client,
        }));

        if (utils.isExactBuild(build)) return resolution;

        // Observed before policy is applied: the log records what upstream had,
        // never what we chose to serve. A pin must not be able to rewrite
        // history, or "is that build missing, or refused?" stops being
        // answerable from the record.
        //
        // Best effort. A read-only data root or a full disk should not fail a
        // resolution that has already succeeded.
        try
        {
            const observations = await CjsToolBuildObservations.read(this.#dataDirectory);

            await observations.Record({
                target: target.id,
                facet: "resources",
                build: resolution.build,
                source: resolution.source ?? null,
                url: resolution.metadataUrl ?? null,
            });
        }
        catch
        {
            // Recording is not the caller's business.
        }

        const policy = await this.#GetPolicy();
        const decided = policy.Decide({
            target: target.id,
            facet: "resources",
            observedLatest: resolution.build,
        });

        return utils.freezeData({
            ...resolution,
            build: decided.build ?? resolution.build,
            reason: decided.reason,
            observedLatest: decided.observedLatest,
            ...(decided.note ? { policyNote: decided.note, policySince: decided.since } : {}),
        });
    }

    /**
     * The user's pins and holds, read once per process.
     *
     * Cached because a policy file is edited by a person between runs, not
     * during one, and re-reading it per resolution would put a file read in
     * front of every request to save a user a restart.
     *
     * @returns {Promise<CjsToolBuildPolicy>} The policy from the data root;
     *   empty when the file is absent.
     * @throws {Error} When the policy file exists but cannot be read or parsed.
     */
    async #GetPolicy()
    {
        this.#policy ??= CjsToolBuildPolicy.read(this.#dataDirectory);

        return this.#policy;
    }

    /**
     * Reads one payload by its own address, from whichever store holds it.
     *
     * There are two on disk - the disposable cache, and the durable root that
     * holds overlay payloads - and a content address is the same name in both,
     * so the answer cannot depend on which is asked first. Both are consulted
     * because an address alone does not say which store a payload came from, and
     * requiring the caller to know would put build knowledge back into a lookup
     * whose whole point is not needing any.
     *
     * Returns null rather than fetching when nothing holds it: this reads the
     * stores only. The addressed route acquires a miss itself, when a target's
     * composed index the service has open knows the address, through that
     * index's path read.
     *
     * The overlay store is asked first, then the cache's raw copy, then its
     * gzipped copy, decompressed.
     *
     * @param {string} address Content address,
     *   `<shard>/<path-fnv1>_<md5>[.<suffix>]`; trimmed and lower-cased.
     * @returns {Promise<{bytes: Buffer, store: string}|null>} The
     *   payload bytes and the store, `overlay` or `cache`, that held them; null
     *   when neither does.
     * @throws {TypeError} When the address is malformed.
     */
    async ReadPayloadByAddress(address)
    {
        const location = String(address ?? "").trim().toLowerCase();

        if (!/^[a-f0-9]{2}\/[a-f0-9]{16}_[a-f0-9]{32}(?:\.[a-z0-9._-]+)?$/u.test(location))
        {
            throw new TypeError(`Invalid payload address: ${address}`);
        }

        if (this.#overlays)
        {
            try
            {
                return {
                    bytes: await this.#overlays.ReadStoredPayload(location),
                    store: "overlay",
                    };
            }
            catch (error)
            {
                if (error?.code !== "ENOENT")
                {
                    throw error;
                }
            }
        }

        const cached = this.#cache
            ? await this.#cache.ReadPayload(null, "res", location)
            : null;

        if (cached?.bytes) return { bytes: cached.bytes, store: "cache" };

        // The compressed copy answers for the raw one, because migration REMOVES
        // the raw file. A caller asking by the plain address asked for the
        // payload, not for a representation of it, so it is decompressed here
        // rather than refused - which is what keeps every existing url working
        // through and after the migration.
        const encoded = this.#cache
            ? await this.#cache.ReadPayload(null, "res", `${location}.gz`)
            : null;

        return encoded?.bytes
            ? { bytes: gunzipSync(Buffer.from(encoded.bytes)), store: "cache" }
            : null;
    }

    /**
     * Reads one payload by address, GZIPPED, migrating the store as it goes.
     *
     * The compressed copy is what the store keeps, so the bytes that leave at
     * request time are READ rather than made - a 176MB space object factory is
     * never gzipped per request.
     *
     * ## Migrating an existing store
     *
     * An installed cache is full of raw payloads, and re-downloading them to
     * change their representation would be absurd: the bytes are already here
     * and already proven. So the first ask compresses in place - gzip, CONFIRM
     * the result decompresses to exactly what went in, write the compressed
     * copy, and only then remove the raw one.
     *
     * The order is the whole safety argument. Nothing is deleted until its
     * replacement is written and has been read back as correct, so an
     * interruption leaves either the raw file or both, and both is
     * self-correcting on the next ask. It never leaves neither.
     *
     * ## The durable store is not migrated
     *
     * Overlay payloads are mirrored user data, not a cache this service is
     * free to rewrite, so they are compressed for transfer and left as they are
     * on disk. `.cache/tool-core` is deletable by design; the overlay root is
     * not.
     *
     * @param {string} address Content address,
     *   `<shard>/<path-fnv1>_<md5>[.<suffix>]`; trimmed and lower-cased.
     * @returns {Promise<{bytes: Buffer, store: string, encoded: boolean}|null>}
     *   gzipped bytes, the store that held the payload (`cache` or `overlay`)
     *   and `encoded` true, or null when nothing holds it
     * @throws {TypeError} When the address is malformed.
     * @throws {Error} When the compressed copy does not decompress to its
     *   source.
     */
    async ReadCompressedPayloadByAddress(address)
    {
        const location = String(address ?? "").trim().toLowerCase();

        if (!/^[a-f0-9]{2}\/[a-f0-9]{16}_[a-f0-9]{32}(?:\.[a-z0-9._-]+)?$/u.test(location))
        {
            throw new TypeError(`Invalid payload address: ${address}`);
        }

        const stored = this.#cache
            ? await this.#cache.ReadPayload(null, "res", `${location}.gz`)
            : null;

        if (stored?.bytes)
        {
            return { bytes: stored.bytes, store: "cache", encoded: true };
        }

        if (this.#overlays)
        {
            try
            {
                const bytes = await this.#overlays.ReadStoredPayload(location);

                return {
                    bytes: gzipSync(Buffer.from(bytes), { level: 1 }),
                    store: "overlay",
                    encoded: true,
                    };
            }
            catch (error)
            {
                if (error?.code !== "ENOENT")
                {
                    throw error;
                }
            }
        }

        const raw = this.#cache
            ? await this.#cache.ReadPayload(null, "res", location)
            : null;

        if (!raw?.bytes) return null;

        const source = Buffer.from(raw.bytes);
        // Level 1 deliberately: measured on the real corpus (2026-09-20) a hull
        // reaches 17-48% and the whole space object factory 42%, and the levels
        // above spend seconds of cpu for a few more percent of a transfer.
        const compressed = gzipSync(source, { level: 1 });

        // Confirmed before anything is removed. A compressor that silently
        // produced something else would otherwise be found by the reader that
        // could no longer load a ship, long after the original was gone.
        if (!gunzipSync(compressed).equals(source))
        {
            throw new Error(`Compressed payload does not decompress to its source: ${location}`);
        }

        await this.#cache.WritePayload(null, "res", `${location}.gz`, compressed);

        try
        {
            await fs.unlink(this.#cache.GetPayloadPath(null, "res", location));
        }
        catch (error)
        {
            // Already gone, or held open by another reader on Windows. The
            // compressed copy is written and answers from here on, so a raw file
            // that outlives it is wasted disk rather than a wrong answer.
            if (error?.code !== "ENOENT" && error?.code !== "EBUSY" && error?.code !== "EPERM")
            {
                throw error;
            }
        }

        return { bytes: compressed, store: "cache", encoded: true };
    }

    /**
     * Reads the complete target/build app/res index graph.
     *
     * @param {object} [options={}] Build selection, as `ResolveBuild` takes it;
     *   `target` is required.
     * @returns {Promise<CjsToolIndexGraph>} The complete index graph.
     * @throws {TypeError} When no target is given.
     * @throws {Error} When the target or build cannot be resolved or an index
     *   cannot be read.
     */
    async ReadIndexes(options = {})
    {
        return this.#indexes.Read(this.#NormalizeSourceOptions(options));
    }

    /**
     * Reads complete indexes through a short public target alias.
     *
     * @param {string} targetValue Public target id.
     * @param {string|number} [build="latest"] Build reference.
     * @param {object} [options={}] Further build selection; `client` defaults
     *   to the target's.
     * @returns {Promise<CjsToolIndexGraph>} The complete index graph.
     * @throws {Error} When the target is unknown, or the build or an index
     *   cannot be read.
     */
    async ReadTargetIndexes(targetValue, build = "latest", options = {})
    {
        const target = this.#targets.Get(targetValue);

        return this.ReadIndexes({
            ...options,
            ...target.CreateIndexOptions({
                build,
                client: options.client ?? target.client,
            }),
        });
    }

    /**
     * Opens a complete target/build index as a cached byte source.
     *
     * No overlays are composed; see `OpenTarget`.
     *
     * @param {object} [options={}] Build selection, as `ResolveBuild` takes it;
     *   `target` is required.
     * @returns {Promise<CjsToolIndexSource>} The source over the build's
     *   official indexes.
     * @throws {Error} When the indexes cannot be read.
     */
    async Open(options = {})
    {
        const indexes = await this.ReadIndexes(options);

        return new CjsToolIndexSource({
            indexes,
            fetch: this.#fetch,
            cache: this.#cache,
            requestTimeoutMs: this.#requestTimeoutMs,
            maxPayloadBytes: this.#maxPayloadBytes,
        });
    }

    /**
     * Opens cached resource access through a short public target alias.
     *
     * Composes, in order, the build's generated index groups, the overlays the
     * target inherits from other targets, and its own overlays; a later
     * overlay of the same name replaces an earlier one.
     *
     * @param {string} targetValue Public target id.
     * @param {string|number} [build="latest"] Build reference.
     * @param {object} [options={}] Further build selection; `client` defaults
     *   to the target's.
     * @returns {Promise<CjsToolIndexSource|CjsToolIndexOverlaySource>} The
     *   official source, or an overlay source when any overlay applies.
     * @throws {Error} When the target is unknown, the indexes cannot be read,
     *   or an overlay or generated index is invalid.
     */
    async OpenTarget(targetValue, build = "latest", options = {})
    {
        const target = this.#targets.Get(targetValue);
        const indexes = await this.ReadTargetIndexes(target.id, build, options);
        const source = new CjsToolIndexSource({
            indexes,
            fetch: this.#fetch,
            cache: this.#cache,
            requestTimeoutMs: this.#requestTimeoutMs,
            maxPayloadBytes: this.#maxPayloadBytes,
        });
        const generated = this.#generated
            ? await this.#generated.OpenTarget(source.target, source.build, {
                game: source.game,
                provider: source.provider,
                buildRef: source.buildRef,
                client: source.client,
            })
            : [];

        if (!this.#overlays && generated.length === 0)
        {
            return source;
        }

        const inherited = [];

        for (const overlaySource of this.#overlays
            ? target.overlaySources
            : [])
        {
            const candidates = await this.#overlays.OpenTarget(
                overlaySource.target,
                source.build,
                {
                    game: source.game,
                    buildRef: source.buildRef,
                    client: source.client,
                    names: overlaySource.names,
                },
            );
            const names = new Set(overlaySource.names);

            inherited.push(...candidates.filter(overlay => names.has(overlay.name)));
        }

        const native = this.#overlays
            ? await this.#overlays.OpenTarget(source.target, source.build, {
                game: source.game,
                provider: source.provider,
                buildRef: source.buildRef,
                client: source.client,
            })
            : [];
        const overlaysByName = new Map();

        // Explicit inherited fallbacks are composed first. A target-local
        // overlay of the same name remains authoritative.
        for (const overlay of [ ...generated, ...inherited, ...native ])
        {
            overlaysByName.set(overlay.name, overlay);
        }
        const overlays = [ ...overlaysByName.values() ];

        return overlays.length
            ? new CjsToolIndexOverlaySource({ source, overlays })
            : source;
    }

    /**
     * Installs one hash-safe generated index group for an exact target build.
     *
     * The target's game and provider come from the target registry.
     *
     * @param {object} [options={}] Group to install, as
     *   `CjsToolIndexGeneratedStore.Install` takes it.
     * @param {string} options.target Public target id.
     * @param {string|number} options.build Exact build.
     * @param {string} options.name Group name.
     * @param {Array<object>} options.entries Content-addressed `res:/` entries.
     * @param {object|null} [options.provenance] Record of what produced the
     *   group.
     * @returns {Promise<CjsToolIndexGeneratedInstall>} The frozen group descriptor with its build
     *   identity.
     * @throws {Error} When there is no shared cache, the target is unknown, or
     *   the installation fails.
     */
    async InstallGeneratedIndex(options = {})
    {
        if (!this.#generated)
        {
            throw new Error(
                "Generated indexes require a configured shared cache",
            );
        }

        const target = this.#targets.Get(options.target);

        return this.#generated.Install({
            ...options,
            target: target.id,
            game: target.game,
            provider: target.provider,
        });
    }

    /**
     * Completes a caller's build selection from the target's index profile.
     *
     * The target selects the profile; a given game or provider must match it.
     * The client defaults to the public target's.
     *
     * @param {object} options Build selection.
     * @param {string} options.target Target id; required.
     * @param {string} [options.game] Expected game.
     * @param {string} [options.provider] Expected provider.
     * @param {string|number} [options.client] Client.
     * @returns {object} The options with the profile's target, game and
     *   provider, and the resolved client.
     * @throws {TypeError} When no target is given.
     * @throws {Error} When the target is unknown or the game or provider does
     *   not match.
     */
    #NormalizeSourceOptions(options)
    {
        if (options.target === undefined || options.target === null)
        {
            throw new TypeError("Index operations require target; game and provider are metadata only");
        }

        const profile = this.#profiles.Get(options.target);
        const publicTarget = this.#targets.List()
            .find(candidate => candidate.id === profile.target) ?? null;

        if (options.game !== undefined
            && String(options.game).trim().toLowerCase() !== profile.game.toLowerCase())
        {
            throw new Error(`Target ${profile.target} does not use game ${options.game}`);
        }
        if (options.provider !== undefined
            && String(options.provider).trim().toLowerCase() !== profile.provider)
        {
            throw new Error(`Target ${profile.target} does not use provider ${options.provider}`);
        }

        return {
            ...options,
            target: profile.target,
            game: profile.game,
            provider: profile.provider,
            client: options.client ?? publicTarget?.client,
        };
    }

}
