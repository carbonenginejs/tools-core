import { CjsToolCache } from "../cache/CjsToolCache.js";

/** @typedef {import("../cache/CjsToolCache.js").CjsToolCacheIndexIdentity} CjsToolCacheIndexIdentity */

/**
 * Index-module adapter over tools-core's one shared cache.
 */
export class CjsToolIndexCache
{

    /**
     * Creates an index cache backed by the shared tools-core cache.
     *
     * @param {object} [options={}] Cache options.
     * @param {string} [options.directory] Cache root for a new `CjsToolCache`;
     *   ignored when `cache` is given.
     * @param {CjsToolCache} [options.cache=new CjsToolCache(directory)] Shared
     *   cache to adapt.
     * @throws {TypeError} When `cache` is not a `CjsToolCache`.
     */
    constructor({ directory, cache = new CjsToolCache(directory) } = {})
    {
        if (!(cache instanceof CjsToolCache))
        {
            throw new TypeError("CjsToolIndexCache cache must be a CjsToolCache");
        }

        this.cache = cache;
        this.directory = cache.directory;
        Object.freeze(this);
    }

    /**
     * Gets the deterministic cache path for one build index.
     *
     * Forwards to `CjsToolCache.GetIndexPath`.
     *
     * @param {...(string|number|CjsToolCacheIndexIdentity)} identity Target, build and file name,
     *   or an identity object, as `CjsToolCache.GetIndexPath` takes them.
     * @returns {string} Absolute index path.
     */
    GetIndexPath(...identity)
    {
        return this.cache.GetIndexPath(...identity);
    }

    /**
     * Gets the deterministic cache path for one content-addressed payload.
     *
     * Payloads are shared across targets, so only the location selects the
     * path.
     *
     * @param {string|null} _target Target id; unused.
     * @param {string} _root Index root, such as `res`; unused.
     * @param {string} location Indexed storage path, shard first.
     * @returns {string} Absolute payload path under the shared ResFiles tree.
     */
    GetPayloadPath(_target, _root, location)
    {
        return this.cache.GetRemoteFilePath(location);
    }

    /**
     * Reads cached build-index bytes or returns null when absent.
     *
     * Forwards to `CjsToolCache.ReadIndex`.
     *
     * @param {...(string|number|CjsToolCacheIndexIdentity)} identity Target, build and file name,
     *   or an identity object, as `CjsToolCache.ReadIndex` takes them.
     * @returns {Promise<{cachePath: string, bytes: Buffer}|null>} The cached
     *   path and bytes, or null when absent.
     */
    async ReadIndex(...identity)
    {
        return this.cache.ReadIndex(...identity);
    }

    /**
     * Writes immutable build-index bytes to their deterministic location.
     *
     * Forwards to `CjsToolCache.WriteIndex`.
     *
     * @param {...(string|number|CjsToolCacheIndexIdentity|Uint8Array|ArrayBuffer)} identity
     *   Target, build, file name and bytes, as `CjsToolCache.WriteIndex` takes
     *   them.
     * @returns {Promise<string>} The absolute path written.
     */
    async WriteIndex(...identity)
    {
        return this.cache.WriteIndex(...identity);
    }

    /**
     * Reads cached payload bytes or returns null when absent.
     *
     * @param {string|null} _target Target id; unused.
     * @param {string} _root Index root, such as `res`; unused.
     * @param {string} location Indexed storage path, shard first.
     * @returns {Promise<{bytes: Buffer, cachePath: string}|null>} The cached
     *   bytes and path, or null when absent.
     */
    async ReadPayload(_target, _root, location)
    {
        return this.cache.ReadRemote(location);
    }

    /**
     * Writes immutable payload bytes to their content-addressed location.
     *
     * An existing payload at the same location is kept.
     *
     * @param {string|null} _target Target id; unused.
     * @param {string} _root Index root, such as `res`; unused.
     * @param {string} location Indexed storage path, shard first.
     * @param {Uint8Array|ArrayBuffer} bytes Validated payload bytes.
     * @returns {Promise<string>} The absolute payload path.
     */
    async WritePayload(_target, _root, location, bytes)
    {
        return (await this.cache.WriteRemote(location, bytes)).cachePath;
    }

}
