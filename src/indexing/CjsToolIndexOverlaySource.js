import {
    CJS_INDEX_EXTERNAL_RESOLUTION,
    CjsToolIndexSource,
} from "./CjsToolIndexSource.js";
import { normalizeLogicalPath } from "./CjsToolIndexEntry.js";
import { CjsToolIndexOverlay } from "./CjsToolIndexOverlayStore.js";
import * as utils from "../utils.js";
import crypto from "node:crypto";

/** @typedef {import("./CjsToolIndexGraph.js").CjsToolIndexResolution} CjsToolIndexResolution */
/** @typedef {import("./CjsToolIndexSource.js").CjsToolIndexFetchResult} CjsToolIndexFetchResult */

/** The build's resource index, which a client loads to learn what exists. */
const ResourceIndexPath = "app:/resfileindex.txt";

/** Composes persistent target overlays around one official immutable index source. */
export class CjsToolIndexOverlaySource
{

    #overlaysByName = null;

    #source = null;

    /** The composed resource index, built on first request; this view never changes. */
    #composedIndex = null;

    /**
     * Creates a exact-build index index overlay source from caller-supplied
     * configuration.
     *
     * `availableIndexes` lists the official indexes, then the overlays.
     *
     * @param {object} options Source parts.
     * @param {CjsToolIndexSource} options.source The official index source.
     * @param {Array<CjsToolIndexOverlay>} options.overlays Opened overlays, in
     *   precedence order: a later overlay wins over an earlier one of the same
     *   mode.
     * @throws {TypeError} When `source` or an overlay has the wrong type.
     * @throws {Error} When an overlay's name repeats or matches an official
     *   index.
     */
    constructor({ source, overlays })
    {
        if (!(source instanceof CjsToolIndexSource))
        {
            throw new TypeError("CjsToolIndexOverlaySource requires a CjsToolIndexSource");
        }

        if (!Array.isArray(overlays) || overlays.some(
            (overlay) => !(overlay instanceof CjsToolIndexOverlay),
        ))
        {
            throw new TypeError("CjsToolIndexOverlaySource overlays must be CjsToolIndexOverlay values");
        }

        const officialNames = new Set(source.indexes.availableIndexes);
        const overlayNames = new Set();

        for (const overlay of overlays)
        {
            if (officialNames.has(overlay.name))
            {
                throw new Error(`Overlay name conflicts with an official index: ${overlay.name}`);
            }

            if (overlayNames.has(overlay.name))
            {
                throw new Error(`Duplicate overlay name: ${overlay.name}`);
            }

            overlayNames.add(overlay.name);
        }

        this.#source = source;
        this.#overlaysByName = new Map(overlays.map((overlay) => [ overlay.name, overlay ]));
        this.indexes = source.indexes;
        this.target = source.target;
        this.game = source.game;
        this.provider = source.provider;
        this.buildRef = source.buildRef;
        this.build = source.build;
        this.client = source.client;
        this.app = source.app;
        this.res = source.res;
        this.cacheDirectory = source.cacheDirectory;
        this.overlays = Object.freeze([ ...overlays ]);
        this.availableIndexes = Object.freeze([
            ...source.indexes.availableIndexes,
            ...this.#overlaysByName.keys(),
        ]);
        Object.freeze(this);
    }

    /**
     * Resolves override overlays, the official graph, then fallback overlays.
     *
     * Non-`res:` paths go to the official source. Naming an overlay or an
     * official index resolves in that one only.
     *
     * @param {string} logicalPath Logical path, with or without a root.
     * @param {object} [options={}] Lookup options.
     * @param {string} [options.root="res"] Root for a path without one.
     * @param {string} [options.indexName] Overlay or official index to resolve
     *   in; `all` or absent composes every one.
     * @returns {CjsToolIndexResolution} The winning resolution.
     * @throws {Error} When the path or index name is invalid, or nothing
     *   declares the path (code `CJS_RESOURCE_NOT_FOUND`, status 404).
     */
    Resolve(logicalPath, options = {})
    {
        const normalizedPath = normalizeLogicalPath(logicalPath, options.root ?? "res");
        const indexName = normalizeOptionalIndexName(options.indexName);

        if (!normalizedPath.startsWith("res:/"))
        {
            return this.#source.Resolve(normalizedPath, options);
        }

        if (indexName && indexName !== "all")
        {
            const overlay = this.#overlaysByName.get(indexName);

            if (overlay)
            {
                const resolution = overlay.Resolve(normalizedPath);

                if (!resolution)
                {
                    throw createMissingError(normalizedPath, overlay.name);
                }

                return resolution;
            }

            return this.#source.Resolve(normalizedPath, options);
        }

        const override = this.#ResolveOverlay(normalizedPath, "override");

        if (override)
        {
            return override;
        }

        let sourceError;

        try
        {
            return this.#source.Resolve(normalizedPath, options);
        }
        catch (error)
        {
            if (error?.code !== "CJS_RESOURCE_NOT_FOUND")
            {
                throw error;
            }

            sourceError = error;
        }

        const fallback = this.#ResolveOverlay(normalizedPath, "fallback");

        if (fallback)
        {
            return fallback;
        }

        throw sourceError;
    }

    /**
     * Matches the composed resource view without duplicating shadowed paths.
     *
     * An override match hides the official and fallback matches of the same
     * path, and an official match hides a fallback one. `app` and other roots
     * go to the official source.
     *
     * @param {string} pattern Path pattern.
     * @param {object} [options={}] Match options.
     * @param {string} [options.root="res"] `res`, `app` or `all`.
     * @param {string} [options.type="wildcard"] Pattern type.
     * @param {string} [options.flags] Regular-expression flags.
     * @param {string} [options.indexName] Overlay or official index to match
     *   in; `all` or absent composes every one.
     * @returns {ReadonlyArray<CjsToolIndexResolution>} Matches sorted by
     *   logical path, frozen.
     * @throws {Error} When the pattern, root or index name is invalid.
     */
    Match(pattern, options = {})
    {
        const root = String(options.root ?? "res").trim().toLowerCase();
        const indexName = normalizeOptionalIndexName(options.indexName);

        if (root === "app")
        {
            return this.#source.Match(pattern, options);
        }

        if (![ "all", "res" ].includes(root))
        {
            return this.#source.Match(pattern, options);
        }

        if (indexName && indexName !== "all")
        {
            const overlay = this.#overlaysByName.get(indexName);

            return overlay ? overlay.Match(pattern, options) : this.#source.Match(pattern, options);
        }

        const sourceResults = this.#source.Match(pattern, options);
        const overrideResults = this.#MatchOverlays(pattern, "override", options);
        const fallbackResults = this.#MatchOverlays(pattern, "fallback", options);
        const overridePaths = new Set(overrideResults.map((item) => item.logicalPath));
        const sourcePaths = new Set(sourceResults.map((item) => item.logicalPath));
        const results = [ ...overrideResults ];

        // Complete target indexes are large enough to exceed the JavaScript
        // argument stack if their entries are spread into push().
        for (const item of sourceResults)
        {
            if (!overridePaths.has(item.logicalPath)) results.push(item);
        }
        for (const item of fallbackResults)
        {
            if (!overridePaths.has(item.logicalPath) && !sourcePaths.has(item.logicalPath))
            {
                results.push(item);
            }
        }

        return Object.freeze(results.sort((left, right) =>
            left.logicalPath.localeCompare(right.logicalPath)));
    }

    /**
     * Fetches one composed resource, reading overlays from persistent storage.
     *
     * `app:/resfileindex.txt` is answered with the COMPOSED index: every res:/
     * path this view resolves, overlays included, in the build index's own row
     * form. A client discovers what exists from that file (BePaths over a
     * RemoteFileCache), so an overlay missing from it cannot be found at all.
     * Naming an index (`indexName`) still returns the official file unchanged.
     *
     * @param {string} logicalPath Logical path, with or without a root.
     * @param {object} [options={}] Lookup and fetch options.
     * @param {string} [options.root] Root for a path without one.
     * @param {string} [options.indexName] Overlay or official index to resolve
     *   in.
     * @param {boolean} [options.refresh] Downloads an official payload even
     *   when cached.
     * @param {object} [options.fetchOptions] Fetch request options.
     * @returns {Promise<CjsToolIndexFetchResult>} The payload; a persistent
     *   overlay payload also carries `persistentPath`.
     * @throws {Error} When the path is not declared or the payload cannot be
     *   read or downloaded.
     */
    async Fetch(logicalPath, options = {})
    {
        if (!options.indexName && normalizeLogicalPath(logicalPath, options.root ?? "res") === ResourceIndexPath)
        {
            return this.#FetchComposedIndex();
        }

        const resolution = this.Resolve(logicalPath, options);

        return this.#FetchResolution(resolution, options);
    }

    /**
     * Reads one composed resource as an ArrayBuffer.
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
     * Fetches every composed wildcard or regular-expression match.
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
                    `Matched path has conflicting declarations; select an index: `
                    + match.logicalPath,
                );
            }

            paths.add(match.logicalPath);
        }

        let cursor = 0;
        const workers = Array.from(
            { length: Math.min(concurrency, matches.length) },
            async () =>
            {
                while (cursor < matches.length)
                {
                    const index = cursor++;

                    results[index] = await this.#FetchResolution(matches[index], options);
                }
            },
        );

        await Promise.all(workers);

        return Object.freeze(results);
    }

    /**
     * Acquires resolution metadata through the configured exact-build index
     * source.
     *
     * An official resolution is fetched by the official source; a remote
     * overlay's is downloaded and checked by it; a generated-cache overlay's is
     * read from the shared cache; a persistent overlay's is read from disk.
     *
     * @param {CjsToolIndexResolution} resolution Resolution to fetch.
     * @param {object} options Fetch options, as `Fetch` takes them.
     * @returns {Promise<CjsToolIndexFetchResult>} The payload; a persistent
     *   overlay payload also carries `persistentPath`.
     * @throws {Error} When the payload cannot be read or downloaded.
     */
    async #FetchResolution(resolution, options)
    {
        if (!resolution.overlay)
        {
            return this.#source.Fetch(resolution.logicalPath, {
                ...options,
                indexName: resolution.indexName,
            });
        }

        const overlay = this.#overlaysByName.get(resolution.overlay);

        if (overlay.storageKind === "remote-overlay")
        {
            return this.#source.FetchResolution(
                resolution,
                options,
                CJS_INDEX_EXTERNAL_RESOLUTION,
            );
        }
        if (overlay.storageKind === "generated-cache")
        {
            return this.#source.FetchCachedResolution(resolution);
        }

        const payload = await overlay.Read(resolution.record);

        return Object.freeze({
            resolution,
            bytes: utils.toArrayBuffer(payload.bytes),
            byteLength: payload.bytes.byteLength,
            cacheHit: true,
            cachePath: null,
            persistentPath: payload.payloadPath,
        });
    }

    /**
     * The composed resource index: one row per path in `Match("res:/**")`,
     * which already applies override overlays, the official groups and
     * fallback overlays in resolution order. It has no content address and is
     * not the official file, so its checksum is of its own bytes.
     *
     * Built once and kept, since this view never changes.
     *
     * @returns {CjsToolIndexFetchResult} The frozen composed index, with a
     *   `composed-index` resolution and `persistentPath` null.
     */
    #FetchComposedIndex()
    {
        if (this.#composedIndex === null)
        {
            const rows = this.Match("res:/**").map(item => FormatIndexRow(item.record));
            const bytes = Buffer.from(rows.length ? `${rows.join("\n")}\n` : "", "utf8");
            const checksum = crypto.createHash("md5").update(bytes).digest("hex");

            this.#composedIndex = Object.freeze({
                resolution: Object.freeze({
                    target: this.target,
                    game: this.game,
                    provider: this.provider,
                    build: this.build,
                    logicalPath: ResourceIndexPath,
                    artifactKind: "composed-index",
                    storageKind: "composed-index",
                    overlay: this.overlays.map(overlay => overlay.name).join(",") || undefined,
                    record: Object.freeze({ logicalPath: ResourceIndexPath, checksum }),
                }),
                bytes: utils.toArrayBuffer(bytes),
                byteLength: bytes.byteLength,
                cacheHit: true,
                cachePath: null,
                persistentPath: null,
            });
        }

        return this.#composedIndex;
    }

    /**
     * Selects the overlay result from available exact-build index evidence.
     *
     * @param {string} logicalPath Normalized logical path.
     * @param {string} mode `override` or `fallback`.
     * @returns {CjsToolIndexResolution|null} The last overlay of that mode
     *   that declares the path, or null.
     */
    #ResolveOverlay(logicalPath, mode)
    {
        // Later overlays clobber earlier records of the same logical path:
        // the last defined overlay declaring the path owns the record.
        const matches = this.overlays
            .filter((overlay) => overlay.mode === mode)
            .map((overlay) => overlay.Resolve(logicalPath))
            .filter(Boolean);

        return matches.length ? matches[matches.length - 1] : null;
    }

    /**
     * Coordinates exact-build index match overlays behavior against current
     * immutable source evidence.
     *
     * @param {string} pattern Path pattern.
     * @param {string} mode `override` or `fallback`.
     * @param {object} options Matcher options: `type` and `flags`.
     * @returns {Array<CjsToolIndexResolution>} One resolution per matched
     *   path; a later overlay replaces an earlier one's.
     * @throws {Error} When the pattern or type is invalid.
     */
    #MatchOverlays(pattern, mode, options)
    {
        const resultsByPath = new Map();

        for (const overlay of this.overlays.filter((item) => item.mode === mode))
        {
            for (const resolution of overlay.Match(pattern, options))
            {
                // Later overlays clobber earlier records of the same path.
                resultsByPath.set(resolution.logicalPath, resolution);
            }
        }

        return [ ...resultsByPath.values() ];
    }

}

/**
 * One index record as a build-index row: path, stored name, md5, size,
 * compressed size, then the binary operation only when a record has one, so an
 * official row keeps its five columns (RemoteFileCache.cpp:328-377 reads four).
 */
function FormatIndexRow(record)
{
    const columns = [
        record.logicalPath,
        record.location ?? "",
        record.checksum ?? "",
        record.uncompressedSize ?? "",
        record.compressedSize ?? "",
    ];

    if (record.binaryOperation) columns.push(record.binaryOperation);

    return columns.join(",");
}

function normalizeOptionalIndexName(value)
{
    if (value === undefined || value === null || value === "")
    {
        return null;
    }

    const name = String(value).trim().toLowerCase();

    if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name))
    {
        throw new Error(`Invalid resource index name: ${value}`);
    }

    return name;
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

function createMissingError(logicalPath, overlay)
{
    const error = new Error(`Resource file not found in overlay ${overlay}: ${logicalPath}`);

    error.code = "CJS_RESOURCE_NOT_FOUND";
    error.statusCode = 404;

    return error;
}
