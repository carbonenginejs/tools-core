import { CjsToolPayloadCheck } from "../cache/CjsToolPayloadCheck.js";
import { CjsToolIndexCache } from "./CjsToolIndexCache.js";
import { CjsToolIndexGraph } from "./CjsToolIndexGraph.js";
import { CjsToolBoundedFetch } from "../internal/CjsToolBoundedFetch.js";
import * as utils from "../utils.js";
import { fetchWithUserAgent } from "../internal/CjsToolUserAgent.js";

/** @typedef {import("./CjsToolIndexEntry.js").CjsToolIndexEntry} CjsToolIndexEntry */
/** @typedef {import("./CjsToolIndexGraph.js").CjsToolIndexResolution} CjsToolIndexResolution */

/**
 * One fetched payload, as `CjsToolIndexSource.Fetch` returns it (frozen).
 *
 * @typedef {object} CjsToolIndexFetchResult
 * @property {CjsToolIndexResolution} resolution The resolution that was fetched.
 * @property {ArrayBuffer} bytes A standalone copy of the payload bytes.
 * @property {number} byteLength Payload length in bytes.
 * @property {boolean} cacheHit Whether the bytes came from the cache.
 * @property {string|null} cachePath Local cache path, or null without a cache.
 */

/** Internal capability used by the composed overlay source. */
export const CJS_INDEX_EXTERNAL_RESOLUTION = Symbol("CjsToolIndexExternalResolution");

/**
 * Cached, read-only remote payload source opened from one complete index graph.
 */
export class CjsToolIndexSource
{

    #fetch = null;

    #cache = null;

    #inflight = null;

    #maxPayloadBytes = 0;

    #requestTimeoutMs = 0;

    /**
     * Opens cached payload reads over one immutable target/build index.
     *
     * @param {object} options Source options.
     * @param {CjsToolIndexGraph} options.indexes The complete index graph.
     * @param {typeof fetch} [options.fetch=fetchWithUserAgent] Fetch-compatible
     *   function for payload requests.
     * @param {CjsToolIndexCache|null} [options.cache=null] Payload cache; null
     *   downloads every read.
     * @param {number} [options.requestTimeoutMs=30000] Request timeout.
     * @param {number} [options.maxPayloadBytes=268435456] Largest payload
     *   accepted.
     * @throws {TypeError} When `indexes`, `fetch` or `cache` has the wrong
     *   type, or a limit is not a positive safe integer.
     */
    constructor({
        indexes,
        fetch = fetchWithUserAgent,
        cache = null,
        requestTimeoutMs = 30000,
        maxPayloadBytes = 256 * 1024 * 1024,
    })
    {
        if (!(indexes instanceof CjsToolIndexGraph))
        {
            throw new TypeError("CjsToolIndexSource requires a CjsToolIndexGraph");
        }

        if (typeof fetch !== "function")
        {
            throw new TypeError("CjsToolIndexSource requires fetch");
        }

        if (cache !== null && !(cache instanceof CjsToolIndexCache))
        {
            throw new TypeError("CjsToolIndexSource cache must be a CjsToolIndexCache or null");
        }

        CjsToolBoundedFetch.normalizeLimit(requestTimeoutMs, "requestTimeoutMs");
        CjsToolBoundedFetch.normalizeLimit(maxPayloadBytes, "maxPayloadBytes");

        this.indexes = indexes;
        this.target = indexes.target;
        this.game = indexes.game;
        this.provider = indexes.provider;
        this.buildRef = indexes.buildRef;
        this.build = indexes.build;
        this.client = indexes.client;
        this.app = indexes.app;
        this.res = indexes.res;
        this.cacheDirectory = cache?.directory ?? null;
        this.#fetch = fetch;
        this.#cache = cache;
        this.#inflight = new Map();
        this.#requestTimeoutMs = requestTimeoutMs;
        this.#maxPayloadBytes = maxPayloadBytes;

        Object.freeze(this);
    }

    /**
     * Resolves one exact logical path without downloading it.
     *
     * Same as `CjsToolIndexGraph.Resolve`.
     *
     * @param {string} logicalPath Logical path, with or without a root.
     * @param {object} [options={}] Lookup options: `root` and `indexName`.
     * @returns {CjsToolIndexResolution} The resolution.
     * @throws {Error} When the path is invalid or not declared.
     */
    Resolve(logicalPath, options = {})
    {
        return this.indexes.Resolve(logicalPath, options);
    }

    /**
     * Matches logical paths without downloading them.
     *
     * Same as `CjsToolIndexGraph.Match`.
     *
     * @param {string} pattern Path pattern.
     * @param {object} [options={}] Match options: `root`, `type`, `flags` and
     *   `indexName`.
     * @returns {ReadonlyArray<CjsToolIndexResolution>} Matches sorted by
     *   logical path.
     * @throws {Error} When the root, pattern or index name is invalid.
     */
    Match(pattern, options = {})
    {
        return this.indexes.Match(pattern, options);
    }

    /**
     * Fetches one exact file, reusing validated cached bytes when available.
     *
     * @param {string} logicalPath Logical path, with or without a root.
     * @param {object} [options={}] Lookup and fetch options.
     * @param {string} [options.root] Root for a path without one.
     * @param {string} [options.indexName] Resource index to resolve in.
     * @param {boolean} [options.refresh] Downloads even when the payload is
     *   cached.
     * @param {object} [options.fetchOptions] Fetch request options; its
     *   `signal` also bounds the body read.
     * @returns {Promise<CjsToolIndexFetchResult>} The payload.
     * @throws {Error} When the path is not declared, the request fails, or the
     *   bytes fail their size or md5 check.
     */
    async Fetch(logicalPath, options = {})
    {
        const resolution = this.Resolve(logicalPath, options);

        return this.FetchResolution(resolution, options);
    }

    /**
     * Fetches one already-resolved immutable resource declaration.
     *
     * The resolution must come from this source unless the caller passes the
     * internal external-resolution capability.
     *
     * @param {CjsToolIndexResolution} resolution Resolution to fetch.
     * @param {object} [options={}] Fetch options: `refresh` and `fetchOptions`.
     * @param {symbol|null} [capability=null] `CJS_INDEX_EXTERNAL_RESOLUTION` to
     *   fetch a resolution this source does not own.
     * @returns {Promise<CjsToolIndexFetchResult>} The payload.
     * @throws {TypeError} When the resolution is incomplete or, without the
     *   capability, not this source's.
     * @throws {Error} When the request fails or the bytes fail their check.
     */
    async FetchResolution(resolution, options = {}, capability = null)
    {
        if (!resolution?.record || !resolution?.logicalPath || !resolution?.sourceUrl)
        {
            throw new TypeError("Resolved resource declaration is required");
        }

        if (capability !== CJS_INDEX_EXTERNAL_RESOLUTION
            && !this.#OwnsResolution(resolution))
        {
            throw new TypeError("Resolved resource declaration does not belong to this source");
        }

        return this.#FetchResolution(resolution, options);
    }

    /**
     * Reads one external hash-safe declaration from the shared cache only.
     *
     * The bytes are not checked: our own tools generated them and recorded
     * their hash when they wrote them.
     *
     * @param {CjsToolIndexResolution} resolution Resolution whose record names
     *   the cached payload.
     * @returns {Promise<CjsToolIndexFetchResult>} The cached payload, with
     *   `cacheHit` true.
     * @throws {TypeError} When the resolution has no record or logical path.
     * @throws {Error} When there is no cache or the payload is not cached (code
     *   `CJS_GENERATED_RESOURCE_UNAVAILABLE`, status 503).
     */
    async FetchCachedResolution(resolution)
    {
        if (!resolution?.record || !resolution?.logicalPath)
        {
            throw new TypeError(
                "Cached resource reads require a resolved declaration",
            );
        }
        if (!this.#cache)
        {
            throw CreateUnavailableError(
                `Generated resource cache is unavailable: ${resolution.logicalPath}`,
            );
        }

        const cached = await this.#cache.ReadPayload(
            this.target,
            resolution.root,
            resolution.record.location,
        );

        if (!cached)
        {
            throw CreateUnavailableError(
                `Generated resource payload is absent: ${resolution.logicalPath}`,
            );
        }

        // Generated by our own tools, which recorded this payload's hash
        // when they wrote it; there is nothing independent to check against.
        const bytes = cached.bytes;

        return Object.freeze({
            resolution,
            bytes: utils.toArrayBuffer(bytes),
            byteLength: bytes.byteLength,
            cacheHit: true,
            cachePath: cached.cachePath,
        });
    }

    /**
     * Reads one exact file as an ArrayBuffer.
     *
     * @param {string} logicalPath Logical path, with or without a root.
     * @param {object} [options={}] Lookup and fetch options, as `Fetch` takes
     *   them.
     * @returns {Promise<ArrayBuffer>} The payload bytes.
     * @throws {Error} When the fetch fails.
     */
    async Read(logicalPath, options = {})
    {
        return (await this.Fetch(logicalPath, options)).bytes;
    }

    /**
     * Fetches every wildcard/regex match with bounded concurrency.
     *
     * @param {string} pattern Path pattern.
     * @param {object} [options={}] Match options, as `Match` takes them, plus
     *   fetch options, as `Fetch` takes them.
     * @param {number} [options.concurrency=4] Parallel fetches, 1 to 64.
     * @returns {Promise<ReadonlyArray<CjsToolIndexFetchResult>>} One payload per
     *   match, in match order.
     * @throws {Error} When the concurrency is invalid, a path matches twice, or
     *   a fetch fails.
     */
    async FetchMatching(pattern, options = {})
    {
        const matches = this.Match(pattern, options);
        const concurrency = normalizeConcurrency(options.concurrency ?? 4);
        const results = new Array(matches.length);
        const paths = new Set();

        for (const match of matches)
        {
            if (paths.has(match.logicalPath))
            {
                throw new Error(
                    `Matched path has conflicting declarations; select an index: ${match.logicalPath}`,
                );
            }

            paths.add(match.logicalPath);
        }

        let cursor = 0;
        const workers = Array.from({ length: Math.min(concurrency, matches.length) }, async () =>
        {
            while (cursor < matches.length)
            {
                const index = cursor++;

                results[index] = await this.#FetchResolution(matches[index], options);
            }
        });

        await Promise.all(workers);

        return Object.freeze(results);
    }

    /**
     * Acquires resolution metadata through the configured exact-build index
     * source.
     *
     * Concurrent fetches of the same record share one read or download.
     *
     * @param {CjsToolIndexResolution} resolution Resolution to fetch.
     * @param {object} options Fetch options: `refresh` and `fetchOptions`.
     * @returns {Promise<CjsToolIndexFetchResult>} The payload.
     * @throws {Error} When the request fails or the bytes fail their check.
     */
    async #FetchResolution(resolution, options)
    {
        const key = CreateInflightKey(resolution, options);
        let promise = this.#inflight.get(key);

        if (!promise)
        {
            promise = this.#ReadOrFetchPayload(resolution, options);
            this.#inflight.set(key, promise);
        }

        try
        {
            const payload = await promise;

            return Object.freeze({
                resolution,
                bytes: utils.toArrayBuffer(payload.bytes),
                byteLength: payload.bytes.byteLength,
                cacheHit: payload.cacheHit,
                cachePath: payload.cachePath,
            });
        }
        finally
        {
            if (this.#inflight.get(key) === promise)
            {
                this.#inflight.delete(key);
            }
        }
    }

    /**
     * Coordinates exact-build index owns resolution behavior against current
     * immutable source evidence.
     *
     * Re-resolves the path in this source and compares record, URL, root,
     * target, build and client.
     *
     * @param {CjsToolIndexResolution} resolution Resolution to check.
     * @returns {boolean} True when this source resolves the path to the same
     *   record.
     */
    #OwnsResolution(resolution)
    {
        let owned;

        try
        {
            owned = this.Resolve(resolution.logicalPath, {
                indexName: resolution.indexName,
            });
        }
        catch
        {
            return false;
        }

        return owned.record === resolution.record
            && owned.sourceUrl === resolution.sourceUrl
            && owned.root === resolution.root
            && owned.target === resolution.target
            && owned.buildRef === resolution.buildRef
            && owned.build === resolution.build
            && owned.client === resolution.client;
    }

    /**
     * Reads or fetch payload data through the active exact-build index boundary.
     *
     * Cached bytes are trusted without re-hashing. Downloaded bytes are
     * checked against the record, then cached.
     *
     * @param {CjsToolIndexResolution} resolution Resolution to read.
     * @param {object} options Fetch options.
     * @param {boolean} [options.refresh] Skips the cache read.
     * @param {object} [options.fetchOptions] Fetch request options.
     * @returns {Promise<{bytes: Buffer, cacheHit: boolean, cachePath: (string|null)}>}
     *   The frozen bytes and where they came from.
     * @throws {Error} When the request fails, the response is not OK or too
     *   large, or the bytes fail their check.
     */
    async #ReadOrFetchPayload(resolution, options)
    {
        if (!options.refresh)
        {
            const cached = await this.#cache?.ReadPayload(
                this.target,
                resolution.root,
                resolution.record.location,
            );

            // Validated when downloaded below and written atomically, so a
            // cached payload is trusted without re-hashing.
            if (cached)
            {
                return Object.freeze({ bytes: cached.bytes, cacheHit: true, cachePath: cached.cachePath });
            }
        }

        const response = await CjsToolBoundedFetch.request(
            this.#fetch,
            resolution.sourceUrl,
            options.fetchOptions ?? {},
            {
                timeoutMs: this.#requestTimeoutMs,
                label: "Index payload request",
            },
        );

        utils.assertOkResponse(response, resolution.sourceUrl);

        const bytes = CjsToolPayloadCheck.validateBytes(
            await CjsToolBoundedFetch.readBytes(response, {
                maxBytes: CjsToolIndexSource.responseLimit(
                    resolution.record,
                    this.#maxPayloadBytes,
                ),
                label: "Index payload response",
                timeoutMs: this.#requestTimeoutMs,
                signal: options.fetchOptions?.signal,
            }),
            resolution.record,
            resolution.logicalPath,
        );
        const cachePath = await this.#cache?.WritePayload(
            this.target,
            resolution.root,
            resolution.record.location,
            bytes,
        ) ?? null;

        return Object.freeze({ bytes, cacheHit: false, cachePath });
    }

    /**
     * Applies both the configured ceiling and an exact declared byte length.
     *
     * @param {CjsToolIndexEntry|object|null|undefined} resource Record whose
     *   `uncompressedSize` declares the expected length, if any.
     * @param {number} maximum Configured ceiling.
     * @returns {number} The smaller of the ceiling and the declared length
     *   (at least 1), or the ceiling when no valid length is declared.
     */
    static responseLimit(resource, maximum)
    {
        const source = resource?.uncompressedSize;

        if (source === undefined || source === null || source === "")
        {
            return maximum;
        }

        const declared = Number(source);

        return Number.isSafeInteger(declared) && declared >= 0
            ? Math.min(maximum, Math.max(1, declared))
            : maximum;
    }

}

function CreateUnavailableError(message)
{
    const error = new Error(message);

    error.code = "CJS_GENERATED_RESOURCE_UNAVAILABLE";
    error.statusCode = 503;

    return error;
}

function CreateInflightKey(resolution, options)
{
    const record = resolution.record;

    return [
        resolution.target ?? "",
        resolution.build ?? "",
        resolution.root,
        resolution.logicalPath,
        record.location,
        record.checksum ?? "",
        record.uncompressedSize ?? "",
        resolution.sourceUrl,
        options.refresh === true ? "refresh" : "cached",
    ].join("\0");
}

function normalizeConcurrency(value)
{
    const result = Number(value);

    if (!Number.isSafeInteger(result) || result < 1 || result > 64)
    {
        throw new Error(`Invalid concurrency: ${value}`);
    }

    return result;
}
