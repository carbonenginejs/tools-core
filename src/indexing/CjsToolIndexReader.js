import path from "node:path";
import { CjsToolPayloadCheck } from "../cache/CjsToolPayloadCheck.js";
import { CjsToolBoundedFetch } from "../internal/CjsToolBoundedFetch.js";
import { CjsToolIndexBuildResolver } from "./CjsToolIndexBuildResolver.js";
import { CjsToolIndexCache } from "./CjsToolIndexCache.js";
import { parseIndexGroup } from "./CjsToolIndexGroup.js";
import { CjsToolIndexTargetProfileRegistry } from "./CjsToolIndexTargetProfileRegistry.js";
import { CjsToolIndexGraph } from "./CjsToolIndexGraph.js";
import * as utils from "../utils.js";
import { fetchWithUserAgent } from "../internal/CjsToolUserAgent.js";

/** @typedef {import("./CjsToolIndexBuildResolver.js").CjsToolIndexBuildReference} CjsToolIndexBuildReference */
/** @typedef {import("./CjsToolIndexEntry.js").CjsToolIndexEntry} CjsToolIndexEntry */
/** @typedef {import("./CjsToolIndexGroup.js").CjsToolIndexGroup} CjsToolIndexGroup */
/** @typedef {import("./CjsToolIndexTargetProfile.js").CjsToolIndexTargetProfile} CjsToolIndexTargetProfile */

/**
 * Reads the complete immutable app/res index graph for one target/build.
 */
export class CjsToolIndexReader
{

    #profiles = null;

    #fetch = null;

    #builds = null;

    #cache = null;

    #maxIndexBytes = 0;

    #requestTimeoutMs = 0;

    /**
     * Creates a complete remote index reader with optional local caching.
     *
     * @param {object} [options={}] Reader options.
     * @param {CjsToolIndexTargetProfileRegistry} [options.profiles=new CjsToolIndexTargetProfileRegistry()]
     *   Target profiles.
     * @param {typeof fetch} [options.fetch=fetchWithUserAgent] Fetch-compatible
     *   function for metadata and index requests.
     * @param {CjsToolIndexCache|null} [options.cache=null] Index cache; null
     *   reads every index from the network.
     * @param {number} [options.requestTimeoutMs=30000] Request timeout.
     * @param {number} [options.maxMetadataBytes=65536] Largest build metadata
     *   response accepted.
     * @param {number} [options.maxIndexBytes=67108864] Largest index file
     *   accepted.
     * @throws {TypeError} When `profiles`, `fetch` or `cache` has the wrong
     *   type, or a limit is not a positive safe integer.
     */
    constructor({
        profiles = new CjsToolIndexTargetProfileRegistry(),
        fetch = fetchWithUserAgent,
        cache = null,
        requestTimeoutMs = 30000,
        maxMetadataBytes = 64 * 1024,
        maxIndexBytes = 64 * 1024 * 1024,
    } = {})
    {
        if (!(profiles instanceof CjsToolIndexTargetProfileRegistry))
        {
            throw new TypeError("CjsToolIndexReader profiles must be a CjsToolIndexTargetProfileRegistry");
        }

        if (typeof fetch !== "function")
        {
            throw new TypeError("CjsToolIndexReader requires fetch");
        }

        if (cache !== null && !(cache instanceof CjsToolIndexCache))
        {
            throw new TypeError("CjsToolIndexReader cache must be a CjsToolIndexCache or null");
        }

        CjsToolBoundedFetch.normalizeLimit(requestTimeoutMs, "requestTimeoutMs");
        CjsToolBoundedFetch.normalizeLimit(maxMetadataBytes, "maxMetadataBytes");
        CjsToolBoundedFetch.normalizeLimit(maxIndexBytes, "maxIndexBytes");

        this.#profiles = profiles;
        this.#fetch = fetch;
        this.#builds = new CjsToolIndexBuildResolver({
            fetch,
            requestTimeoutMs,
            maxMetadataBytes,
        });
        this.#cache = cache;
        this.#requestTimeoutMs = requestTimeoutMs;
        this.#maxIndexBytes = maxIndexBytes;
        Object.freeze(this);
    }

    /**
     * Resolves a friendly or exact build without opening its file indexes.
     *
     * @param {object} [options={}] Build selection.
     * @param {string} [options.target] Target id; defaults to the registry's
     *   default target.
     * @param {string} [options.game] Expected game; checked, never selects.
     * @param {string} [options.provider] Expected provider; checked, never
     *   selects.
     * @param {string|number} [options.build] Build reference; defaults to the
     *   profile's `defaultBuildRef`.
     * @param {string|number} [options.client] Client to resolve against.
     * @returns {Promise<CjsToolIndexBuildReference>} The exact build.
     * @throws {Error} When the target is unknown, the game or provider does not
     *   match it, or the build cannot be resolved.
     */
    async ResolveBuild({ target, game, provider, build, client } = {})
    {
        const profile = this.#ResolveProfile({ target, game, provider });

        return this.#builds.Resolve(
            profile,
            build ?? profile.defaultBuildRef,
            client,
        );
    }

    /**
     * Reads the app index, main res index, and every declared app extension.
     *
     * The app index is `eveonline_<build>.txt`; every `resfileindex*.txt` it
     * declares is then read from the app payload store. Each index is read
     * from the cache when present, otherwise downloaded, checked against its
     * declaration and cached.
     *
     * @param {object} [options={}] Build selection, as `ResolveBuild` takes it.
     * @param {string} [options.target] Target id.
     * @param {string} [options.game] Expected game.
     * @param {string} [options.provider] Expected provider.
     * @param {string|number} [options.build] Build reference.
     * @param {string|number} [options.client] Client to resolve against.
     * @returns {Promise<CjsToolIndexGraph>} The complete index graph.
     * @throws {Error} When the build cannot be resolved, a request fails or
     *   returns too much, an index fails its size or md5 check, or an index
     *   name is invalid or declared twice.
     */
    async Read({ target, game, provider, build, client } = {})
    {
        const profile = this.#ResolveProfile({ target, game, provider });
        const buildReference = await this.#builds.Resolve(
            profile,
            build ?? profile.defaultBuildRef,
            client,
        );

        const appIndexUrl = utils.joinUrl(profile.remote.indexBaseUrl, `eveonline_${buildReference.build}.txt`);
        const appIndex = await this.#ReadGroup({
            target: profile.target,
            build: buildReference.build,
            cacheFileName: "appfileindex.txt",
            sourceUrl: appIndexUrl,
            kind: "appfileindex",
            name: "app",
            root: "app",
        });
        const declarations = discoverIndexDeclarations(appIndex);
        const groups = await Promise.all(declarations.map(async ({ name, resource }) =>
        {
            const sourceUrl = utils.joinUrl(profile.remote.appBaseUrl, resource.location);
            const group = await this.#ReadGroup({
                target: profile.target,
                build: buildReference.build,
                cacheFileName: path.posix.basename(resource.relativePath),
                sourceUrl,
                kind: "resfileindex",
                name,
                root: "res",
                declaration: resource,
                expectedResource: resource,
            });

            return [ name, group ];
        }));
        const indexes = Object.fromEntries(groups);
        const { main = null, ...extensions } = indexes;

        return new CjsToolIndexGraph({
            profile,
            buildReference,
            appIndex,
            mainResIndex: main,
            extensions,
        });
    }

    /**
     * Reads group data through the active exact-build index boundary.
     *
     * A cached copy that fails to parse is replaced from the network.
     *
     * @param {object} options Group to read; the rest is passed to
     *   `parseIndexGroup`.
     * @param {string} options.target Target id.
     * @param {string} options.build Exact build.
     * @param {string} options.cacheFileName File name in the build's cache.
     * @param {string} options.sourceUrl Index URL.
     * @param {string} options.kind Group kind.
     * @param {string} options.name Group name.
     * @param {string} options.root Logical root of the group's paths.
     * @param {CjsToolIndexEntry} [options.declaration] App-index entry that
     *   declared the group.
     * @param {CjsToolIndexEntry} [options.expectedResource] Record the
     *   downloaded bytes are checked against.
     * @returns {Promise<CjsToolIndexGroup>} The parsed group.
     * @throws {Error} When the request fails, the response is not OK or too
     *   large, or the bytes fail their check.
     */
    async #ReadGroup(options)
    {
        const cached = await this.#cache?.ReadIndex(
            options.target,
            options.build,
            options.cacheFileName,
        );

        if (cached)
        {
            try
            {
                // Validated when downloaded below; the cached copy is not
                // re-hashed.
                return parseIndexGroup(Buffer.from(cached.bytes).toString("utf8"), {
                    ...options,
                    cachePath: cached.cachePath,
                    cacheHit: true,
                });
            }
            catch
            {
                // An invalid cache entry is replaced from the immutable source.
            }
        }

        const response = await CjsToolBoundedFetch.request(
            this.#fetch,
            options.sourceUrl,
            {},
            {
                timeoutMs: this.#requestTimeoutMs,
                label: "Index file request",
            },
        );

        utils.assertOkResponse(response, options.sourceUrl);

        const bytes = CjsToolPayloadCheck.validateBytes(
            await CjsToolBoundedFetch.readBytes(response, {
                maxBytes: CjsToolIndexReader.responseLimit(
                    options.expectedResource,
                    this.#maxIndexBytes,
                ),
                label: "Index file response",
                timeoutMs: this.#requestTimeoutMs,
            }),
            options.expectedResource,
            options.sourceUrl,
        );
        const group = parseIndexGroup(bytes.toString("utf8"), {
            ...options,
            cachePath: this.#cache?.GetIndexPath(
                options.target,
                options.build,
                options.cacheFileName,
            ) ?? null,
            cacheHit: false,
        });

        await this.#cache?.WriteIndex(
            options.target,
            options.build,
            options.cacheFileName,
            bytes,
        );

        return group;
    }

    /**
     * Selects the profile result from available exact-build index evidence.
     *
     * Only the target selects; a given game or provider must match the
     * profile's.
     *
     * @param {object} options Profile selection.
     * @param {string} [options.target] Target id; defaults to the registry's
     *   default target.
     * @param {string|null} [options.game] Expected game, compared
     *   case-insensitively.
     * @param {string|null} [options.provider] Expected provider, compared
     *   case-insensitively.
     * @returns {CjsToolIndexTargetProfile} The profile.
     * @throws {Error} When the target is unknown or the game or provider does
     *   not match.
     */
    #ResolveProfile({ target, game, provider })
    {
        const profile = this.#profiles.Get(target);

        if (game !== undefined && game !== null
            && String(game).toLowerCase() !== profile.game.toLowerCase())
        {
            throw new Error(`Target ${profile.target} does not use game ${game}`);
        }

        if (provider !== undefined && provider !== null
            && String(provider).toLowerCase() !== profile.provider)
        {
            throw new Error(`Target ${profile.target} does not use provider ${provider}`);
        }

        return profile;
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

function discoverIndexDeclarations(appIndex)
{
    const declarations = [];
    const names = new Set();

    for (const resource of appIndex.entries)
    {
        const match = resource.logicalPath.match(/^app:\/resfileindex(?:_([^/]+))?\.txt$/u);

        if (!match)
        {
            continue;
        }

        const name = match[1] ?? "main";

        if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name) || names.has(name))
        {
            throw new Error(`Invalid or duplicate app index extension: ${name}`);
        }

        names.add(name);
        declarations.push(Object.freeze({ name, resource }));
    }

    return Object.freeze(declarations);
}
