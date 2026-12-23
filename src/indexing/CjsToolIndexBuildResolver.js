import { CjsToolIndexTargetProfile, normalizeBuildReference } from "./CjsToolIndexTargetProfile.js";
import { CjsToolBoundedFetch } from "../internal/CjsToolBoundedFetch.js";
import * as utils from "../utils.js";
import { fetchWithUserAgent } from "../internal/CjsToolUserAgent.js";

/** @typedef {import("./CjsToolIndexTargetProfile.js").CjsToolIndexTargetClient} CjsToolIndexTargetClient */

/**
 * One build reference resolved to an exact build, as
 * `CjsToolIndexBuildResolver.Resolve` returns it (deep-frozen).
 *
 * @typedef {object} CjsToolIndexBuildReference
 * @property {string} target Target id.
 * @property {string} game Game name.
 * @property {string} provider Provider id.
 * @property {string} buildRef The normalized reference that was resolved.
 * @property {string} build Exact decimal build.
 * @property {string|null} client Client id, or null for an exact build with
 *   no client.
 * @property {string|null} metadataToken The client's metadata token, or null.
 * @property {string|null} metadataUrl The metadata document's URL, or null
 *   when no metadata was read.
 * @property {object|null} metadata The metadata document, or null.
 * @property {"exact"|"latest-remote-metadata"|"remote-metadata"} source How
 *   the build was found.
 */

/**
 * Resolves an exact build or target client to one exact remote build.
 */
export class CjsToolIndexBuildResolver
{

    #fetch = null;

    #latest = null;

    #maxMetadataBytes = 0;

    #now = null;

    #requestTimeoutMs = 0;

    /**
     * Creates a resolver with an injectable Fetch-compatible function.
     *
     * @param {object} [options={}] Resolver options.
     * @param {typeof fetch} [options.fetch=fetchWithUserAgent] Fetch-compatible
     *   function for metadata requests.
     * @param {function(): number} [options.now=Date.now] Clock, in
     *   milliseconds, for the `latest` cache.
     * @param {number} [options.requestTimeoutMs=15000] Metadata request
     *   timeout.
     * @param {number} [options.maxMetadataBytes=65536] Largest metadata
     *   response accepted.
     * @throws {TypeError} When `fetch` or `now` is not a function, or a limit
     *   is not a positive safe integer.
     */
    constructor({
        fetch = fetchWithUserAgent,
        now = Date.now,
        requestTimeoutMs = 15000,
        maxMetadataBytes = 64 * 1024,
    } = {})
    {
        if (typeof fetch !== "function")
        {
            throw new TypeError("CjsToolIndexBuildResolver requires fetch");
        }

        if (typeof now !== "function")
        {
            throw new TypeError("CjsToolIndexBuildResolver now must be a function");
        }

        CjsToolBoundedFetch.normalizeLimit(requestTimeoutMs, "requestTimeoutMs");
        CjsToolBoundedFetch.normalizeLimit(maxMetadataBytes, "maxMetadataBytes");

        this.#fetch = fetch;
        this.#latest = new Map();
        this.#now = now;
        this.#requestTimeoutMs = requestTimeoutMs;
        this.#maxMetadataBytes = maxMetadataBytes;
        Object.freeze(this);
    }

    /**
     * Resolves an exact build, latest build, or target client to one exact build.
     *
     * An exact build resolves without a request. `latest` reads every client's
     * metadata (or only the named client's) and is cached per target and
     * client: for the `eve` target as long as the EVE build schedule allows,
     * for five minutes otherwise. Any other reference names a client whose
     * metadata gives the build.
     *
     * @param {CjsToolIndexTargetProfile|object} profileValue Target profile, or
     *   the data it is built from.
     * @param {string|number} [buildValue] Build reference; defaults to the
     *   profile's `defaultBuildRef`.
     * @param {string|number|null} [clientValue=null] Client to resolve
     *   `latest` or an exact build against.
     * @returns {Promise<CjsToolIndexBuildReference>} The exact build and how it
     *   was found.
     * @throws {TypeError} When a reference is malformed.
     * @throws {Error} When a client is unknown, a client is combined with a
     *   friendly build reference, the target has no clients for `latest`, or
     *   the metadata request or document fails.
     */
    async Resolve(profileValue, buildValue, clientValue = null)
    {
        const profile = CjsToolIndexTargetProfile.from(profileValue);
        const buildRef = normalizeBuildReference(buildValue ?? profile.defaultBuildRef);
        const clientRef = clientValue === null || clientValue === undefined
            ? null
            : normalizeBuildReference(clientValue);

        if (buildRef === "latest")
        {
            return this.#ResolveCached(profile, clientRef, () =>
            {
                if (clientRef)
                {
                    const client = resolveClient(profile, clientRef);

                    return this.#ResolveClient(profile, client, buildRef);
                }

                return this.#ResolveLatest(profile, buildRef);
            });
        }

        if (utils.isExactBuild(buildRef))
        {
            const client = clientRef ? resolveClient(profile, clientRef) : null;

            return utils.freezeData({
                target: profile.target,
                game: profile.game,
                provider: profile.provider,
                buildRef,
                build: buildRef,
                client: client?.id ?? null,
                metadataToken: client?.metadataToken ?? null,
                metadataUrl: null,
                metadata: null,
                source: "exact",
            });
        }

        if (clientRef)
        {
            throw new Error("Use either a client option or a friendly build reference, not both");
        }

        const client = resolveClient(profile, buildRef);

        return this.#ResolveClient(profile, client, buildRef);
    }

    /**
     * Selects the cached result from available exact-build index evidence.
     *
     * Returns the cached promise for the target and client while it has not
     * expired; otherwise starts the resolver and caches its promise. A
     * rejected promise is dropped from the cache.
     *
     * @param {CjsToolIndexTargetProfile} profile Target profile.
     * @param {string|null} clientRef Normalized client reference, or null for
     *   any client.
     * @param {function(): Promise<CjsToolIndexBuildReference>} resolver Starts a
     *   fresh resolution.
     * @returns {Promise<CjsToolIndexBuildReference>} The cached or new
     *   resolution.
     * @throws {TypeError} When the clock returns a non-finite time.
     */
    #ResolveCached(profile, clientRef, resolver)
    {
        const now = Number(this.#now());

        if (!Number.isFinite(now))
        {
            throw new TypeError("CjsToolIndexBuildResolver now returned an invalid time");
        }

        const key = `${profile.target}\0${clientRef ?? "*"}`;
        const cached = this.#latest.get(key);

        if (cached && cached.expiresAt > now)
        {
            return cached.value;
        }

        const ttl = profile.target === "eve"
            ? utils.getEveLatestBuildCacheTTL(now)
            : 5 * 60 * 1000;
        const value = Promise.resolve().then(resolver);
        const entry = Object.freeze({ expiresAt: now + ttl, value });

        this.#latest.set(key, entry);
        value.catch(() =>
        {
            if (this.#latest.get(key) === entry)
            {
                this.#latest.delete(key);
            }
        });

        return value;
    }

    /**
     * Resolves the highest numeric build exposed by any target client.
     *
     * @param {CjsToolIndexTargetProfile} profile Target profile.
     * @param {string} buildRef The normalized reference, `latest`.
     * @returns {Promise<CjsToolIndexBuildReference>} The highest build, with
     *   the client that reported it.
     * @throws {Error} When the target has no clients or a metadata read fails.
     */
    async #ResolveLatest(profile, buildRef)
    {
        const clients = Object.values(profile.clients);

        if (!clients.length)
        {
            throw new Error(`Target ${profile.target} has no clients for latest`);
        }

        const candidates = await Promise.all(
            clients.map((client) => this.#ReadClientMetadata(profile, client)),
        );
        candidates.sort((left, right) => compareBuilds(right.build, left.build));

        const latest = candidates[0];

        return utils.freezeData({
            target: profile.target,
            game: profile.game,
            provider: profile.provider,
            buildRef,
            build: latest.build,
            client: latest.client.id,
            metadataToken: latest.client.metadataToken,
            metadataUrl: latest.metadataUrl,
            metadata: latest.metadata,
            source: "latest-remote-metadata",
        });
    }

    /**
     * Resolves one named target client to its exact remote build.
     *
     * @param {CjsToolIndexTargetProfile} profile Target profile.
     * @param {CjsToolIndexTargetClient} client Client whose metadata to read.
     * @param {string} buildRef The normalized reference that was requested.
     * @returns {Promise<CjsToolIndexBuildReference>} The client's build.
     * @throws {Error} When the metadata read fails or holds no numeric build.
     */
    async #ResolveClient(profile, client, buildRef)
    {
        const candidate = await this.#ReadClientMetadata(profile, client);

        return utils.freezeData({
            target: profile.target,
            game: profile.game,
            provider: profile.provider,
            buildRef,
            build: candidate.build,
            client: candidate.client.id,
            metadataToken: candidate.client.metadataToken,
            metadataUrl: candidate.metadataUrl,
            metadata: candidate.metadata,
            source: "remote-metadata",
        });
    }

    /**
     * Reads and validates the metadata document for one target client.
     *
     * The document is `eveclient_<metadataToken>.json` under the profile's
     * metadata base URL; its `build` (or `buildNumber`) must be numeric.
     *
     * @param {CjsToolIndexTargetProfile} profile Target profile.
     * @param {CjsToolIndexTargetClient} client Client whose metadata to read.
     * @returns {Promise<{build: string, client: CjsToolIndexTargetClient, metadataUrl: string, metadata: object}>}
     *   The exact build, the client, and the document with its URL.
     * @throws {Error} When the request fails, the response is not OK, too
     *   large or not JSON, or the document holds no numeric build.
     */
    async #ReadClientMetadata(profile, client)
    {
        const metadataUrl = utils.joinUrl(
            profile.remote.metadataBaseUrl,
            `eveclient_${client.metadataToken}.json`,
        );
        const response = await CjsToolBoundedFetch.request(
            this.#fetch,
            metadataUrl,
            {},
            {
                timeoutMs: this.#requestTimeoutMs,
                label: "Index build metadata request",
            },
        );

        utils.assertOkResponse(response, metadataUrl);

        const metadata = await CjsToolBoundedFetch.readJson(response, {
            maxBytes: this.#maxMetadataBytes,
            label: "Index build metadata response",
            timeoutMs: this.#requestTimeoutMs,
        });
        const build = parseRemoteBuild(metadata);

        return {
            build,
            client,
            metadataUrl,
            metadata,
        };
    }

}

function parseRemoteBuild(metadata)
{
    return utils.normalizeExactBuild(metadata?.build ?? metadata?.buildNumber, {
        message: "Remote metadata does not contain a numeric build",
    });
}

function resolveClient(profile, value)
{
    const client = profile.ResolveClient(value);

    if (!client)
    {
        throw new Error(`Unknown client for ${profile.target}: ${value}`);
    }

    return client;
}

function compareBuilds(left, right)
{
    const leftBuild = BigInt(left);
    const rightBuild = BigInt(right);

    if (leftBuild > rightBuild) return 1;
    if (leftBuild < rightBuild) return -1;
    return 0;
}
