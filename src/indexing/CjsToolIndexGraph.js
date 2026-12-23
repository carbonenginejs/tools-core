import { normalizeLogicalPath } from "./CjsToolIndexEntry.js";
import { CjsToolIndexTargetProfile } from "./CjsToolIndexTargetProfile.js";
import { createPathMatcher } from "./pathMatcher.js";
import * as utils from "../utils.js";

/** @typedef {import("./CjsToolIndexBuildResolver.js").CjsToolIndexBuildReference} CjsToolIndexBuildReference */
/** @typedef {import("./CjsToolIndexEntry.js").CjsToolIndexEntry} CjsToolIndexEntry */
/** @typedef {import("./CjsToolIndexGroup.js").CjsToolIndexGroup} CjsToolIndexGroup */

/**
 * One logical path resolved to the record that wins for it, with the build
 * identity and the index provenance, as `CjsToolIndexGraph.Resolve` and
 * `Match` return it (deep-frozen). An overlay's resolution has the same shape
 * plus `overlay`, `overlayMode` and `storageKind`.
 *
 * @typedef {object} CjsToolIndexResolution
 * @property {string} target Target id.
 * @property {string} game Game name.
 * @property {string} provider Provider id.
 * @property {string} buildRef The build reference that was resolved.
 * @property {string} build Exact build.
 * @property {string|null} client Client id, or null.
 * @property {string} logicalPath Normalized `<root>:/<path>`.
 * @property {string} root Logical root, `app` or `res`.
 * @property {string} relativePath Path after the root.
 * @property {string} sourceUrl Payload URL.
 * @property {string} artifactKind `hash-safe`; `local-exact` for a
 *   logical-path overlay.
 * @property {CjsToolIndexEntry} record The winning index record.
 * @property {string} indexKind Kind of the owning index group.
 * @property {string} indexName Name of the owning index group.
 * @property {Array<string>} indexNames Every group that declares the same
 *   record, owner first.
 * @property {string} indexUrl Source URL of the owning group.
 * @property {Array<string>} indexUrls Source URLs of `indexNames`.
 * @property {Array<string|null>} indexLogicalPaths App-index paths that
 *   declared `indexNames`, or null.
 * @property {string} [overlay] Overlay name; overlay resolutions only.
 * @property {string} [overlayMode] `fallback` or `override`; overlay
 *   resolutions only.
 * @property {string} [storageKind] Where the overlay keeps its payloads;
 *   overlay resolutions only.
 */

/**
 * Complete immutable app/res index graph for one target and exact build.
 */
export class CjsToolIndexGraph
{

    #profile = null;

    /**
     * Creates a complete build index without merging its component groups.
     *
     * `indexes` holds the main resource index as `main`, when present, plus
     * every extension by name.
     *
     * @param {object} options Graph parts.
     * @param {CjsToolIndexTargetProfile|object} options.profile Target profile.
     * @param {CjsToolIndexBuildReference} options.buildReference The resolved
     *   build.
     * @param {CjsToolIndexGroup} options.appIndex The app index group.
     * @param {CjsToolIndexGroup|null} [options.mainResIndex=null] The main
     *   resource index group.
     * @param {Record<string, CjsToolIndexGroup>} [options.extensions={}]
     *   Extension resource index groups by name.
     */
    constructor({ profile, buildReference, appIndex, mainResIndex = null, extensions = {} })
    {
        this.#profile = CjsToolIndexTargetProfile.from(profile);
        this.target = this.#profile.target;
        this.game = this.#profile.game;
        this.provider = this.#profile.provider;
        this.buildRef = buildReference.buildRef;
        this.build = buildReference.build;
        this.client = buildReference.client;
        this.metadataToken = buildReference.metadataToken;
        this.metadata = buildReference.metadata;
        this.metadataUrl = buildReference.metadataUrl;
        this.app = Object.freeze({
            index: appIndex,
            extensions: Object.freeze({ ...extensions }),
        });
        this.res = Object.freeze({
            index: mainResIndex,
        });
        this.indexes = Object.freeze({
            ...(mainResIndex ? { main: mainResIndex } : {}),
            ...extensions,
        });
        this.availableIndexes = Object.freeze(Object.keys(this.indexes));

        Object.freeze(this);
    }

    /**
     * Gets one independently retained app-declared resource index.
     *
     * @param {string} [name="main"] Index name; matched case-insensitively.
     * @returns {CjsToolIndexGroup} The index group.
     * @throws {Error} When the name is invalid or no such index exists.
     */
    GetIndex(name = "main")
    {
        const indexName = normalizeIndexName(name);
        const index = this.indexes[indexName];

        if (!index)
        {
            throw new Error(`Resource index is not available: ${indexName}`);
        }

        return index;
    }

    /**
     * Resolves one exact logical path across the complete index graph.
     *
     * An `app:` path is looked up in the app index. A `res:` path is looked up
     * in every resource index (or the one named); the last declaring index
     * owns the record.
     *
     * @param {string} logicalPath Logical path, with or without a root.
     * @param {object} [options={}] Lookup options.
     * @param {string} [options.root="res"] Root for a path without one.
     * @param {string} [options.indexName] Resource index to search; `all` or
     *   absent searches every one.
     * @returns {CjsToolIndexResolution} The resolution.
     * @throws {Error} When the path is invalid, its root is not `app` or `res`,
     *   the named index does not exist, or no index declares the path (code
     *   `CJS_RESOURCE_NOT_FOUND`, status 404).
     */
    Resolve(logicalPath, options = {})
    {
        const normalizedPath = normalizeLogicalPath(logicalPath, options.root ?? "res");
        const [ root ] = normalizedPath.split(":/");

        if (root === "app")
        {
            const resource = this.app.index.Find(normalizedPath);

            if (!resource)
            {
                throw createMissingError(`Application file not found: ${normalizedPath}`);
            }

            return this.#CreateResolution(resource, [ this.app.index ]);
        }

        if (root !== "res")
        {
            throw new Error(`Unsupported resource root: ${root}`);
        }

        const matches = this.#FindExactResourceMatches(normalizedPath, options.indexName);

        if (matches.length === 0)
        {
            throw createMissingError(`Resource file not found: ${normalizedPath}`);
        }

        return matches[0];
    }

    /**
     * Finds the record whose payload address is `location`: the app index first, then each resource index.
     *
     * An address names a payload's contents, so the first record that holds it is enough to fetch it; a resource
     * record also names the index that declares it, so a fetch by path reads that index's record, not a later
     * index's record of the same path.
     *
     * @param {string} location A content address, `<shard>/<path-fnv1>_<content-md5>[.<backend>]`, lower case.
     * @returns {{logicalPath: string, indexName: (string|undefined)}|null} Its logical path and declaring index.
     */
    FindByLocation(location)
    {
        for (const resource of this.app.index.entries)
        {
            if (String(resource.location).toLowerCase() === location) return { logicalPath: resource.logicalPath };
        }

        for (const [ indexName, group ] of Object.entries(this.indexes))
        {
            for (const resource of group.entries)
            {
                if (String(resource.location).toLowerCase() === location) return { logicalPath: resource.logicalPath, indexName };
            }
        }

        return null;
    }

    /**
     * Matches logical paths across the composed view: a later index clobbers
     * earlier records of the same logical path, so each path yields one record.
     *
     * @param {string} pattern Path pattern, read as `options.type` says.
     * @param {object} [options={}] Match options.
     * @param {string} [options.root="res"] `res`, `app` or `all`.
     * @param {string} [options.type="wildcard"] `wildcard`, `glob`, `exact` or
     *   `regex`, as `createPathMatcher` takes it.
     * @param {string} [options.flags] Regular-expression flags for `regex`.
     * @param {string} [options.indexName] Resource index to search; `all` or
     *   absent searches every one.
     * @returns {ReadonlyArray<CjsToolIndexResolution>} Matches sorted by
     *   logical path, frozen.
     * @throws {Error} When the root is unsupported, the pattern is invalid, or
     *   the named index does not exist.
     */
    Match(pattern, options = {})
    {
        const root = String(options.root ?? "res").trim().toLowerCase();
        const matcher = createPathMatcher(pattern, {
            type: options.type ?? "wildcard",
            defaultRoot: root === "all" ? "res" : root,
            flags: options.flags,
        });
        const results = [];

        if (root === "app" || root === "all")
        {
            for (const resource of this.app.index.entries)
            {
                if (matcher(resource.logicalPath))
                {
                    results.push(this.#CreateResolution(resource, [ this.app.index ]));
                }
            }
        }

        if (root === "res" || root === "all")
        {
            // A complete res match spans the whole build index; spreading it
            // into push() exceeds the argument limit on real EVE indexes.
            for (const resolution of this.#FindResourceMatches(matcher, options.indexName))
            {
                results.push(resolution);
            }
        }

        if (![ "all", "app", "res" ].includes(root))
        {
            throw new Error(`Unsupported match root: ${root}`);
        }

        return Object.freeze(results.sort((left, right) =>
            left.logicalPath.localeCompare(right.logicalPath)));
    }

    /**
     * Coordinates exact-build index find resource matches behavior against
     * current immutable source evidence.
     *
     * Collects every matching record by logical path across the searched
     * indexes, then keeps one resolution per path: the last declaring index
     * owns it.
     *
     * @param {function(string): boolean} matcher Logical-path predicate.
     * @param {string|null} [indexName] Resource index to search; `all`, null
     *   or absent searches every one.
     * @returns {Array<CjsToolIndexResolution>} One resolution per matched path.
     * @throws {Error} When the named index does not exist.
     */
    #FindResourceMatches(matcher, indexName)
    {
        const groups = indexName === undefined || indexName === null || indexName === "all"
            ? Object.values(this.indexes)
            : [ this.GetIndex(indexName) ];
        const declaringByPath = new Map();

        for (const group of groups)
        {
            for (const resource of group.entries)
            {
                if (!matcher(resource.logicalPath))
                {
                    continue;
                }

                let declaring = declaringByPath.get(resource.logicalPath);

                if (!declaring)
                {
                    declaring = [];
                    declaringByPath.set(resource.logicalPath, declaring);
                }

                declaring.push({ group, resource });
            }
        }

        return [ ...declaringByPath.values() ].map((declaring) =>
        {
            const winner = selectWinningDeclaration(declaring);

            return this.#CreateResolution(winner.resource, winner.groups);
        });
    }

    /**
     * Coordinates exact-build index find exact resource matches behavior against
     * current immutable source evidence.
     *
     * @param {string} logicalPath Normalized `res:` logical path.
     * @param {string|null} [indexName] Resource index to search; `all`, null
     *   or absent searches every one.
     * @returns {Array<CjsToolIndexResolution>} The one winning resolution, or
     *   an empty array when no index declares the path.
     * @throws {Error} When the named index does not exist.
     */
    #FindExactResourceMatches(logicalPath, indexName)
    {
        const groups = indexName === undefined || indexName === null || indexName === "all"
            ? Object.values(this.indexes)
            : [ this.GetIndex(indexName) ];
        const declaring = [];

        for (const group of groups)
        {
            const resource = group.Find(logicalPath);

            if (resource)
            {
                declaring.push({ group, resource });
            }
        }

        if (declaring.length === 0)
        {
            return [];
        }

        const winner = selectWinningDeclaration(declaring);

        return [ this.#CreateResolution(winner.resource, winner.groups) ];
    }

    /**
     * Coordinates exact-build index create resolution behavior against current
     * immutable source evidence.
     *
     * The payload URL joins the profile's app or resource base URL with the
     * record's location.
     *
     * @param {CjsToolIndexEntry} resource The winning record.
     * @param {Array<CjsToolIndexGroup>} groups Groups that declare it, owner
     *   first.
     * @returns {CjsToolIndexResolution} The deep-frozen resolution.
     */
    #CreateResolution(resource, groups)
    {
        const root = resource.prefix;
        const baseUrl = root === "app"
            ? this.#profile.remote.appBaseUrl
            : this.#profile.remote.resBaseUrl;
        const indexNames = groups.map((group) => group.name);

        return utils.freezeData({
            target: this.target,
            game: this.game,
            provider: this.provider,
            buildRef: this.buildRef,
            build: this.build,
            client: this.client,
            logicalPath: resource.logicalPath,
            root,
            relativePath: resource.relativePath,
            sourceUrl: utils.joinUrl(baseUrl, resource.location),
            artifactKind: "hash-safe",
            record: resource,
            indexKind: groups[0].kind,
            indexName: groups[0].name,
            indexNames,
            indexUrl: groups[0].sourceUrl,
            indexUrls: groups.map((group) => group.sourceUrl),
            indexLogicalPaths: groups.map((group) => group.declaration?.logicalPath ?? null),
        });
    }

}

function getResourceIdentity(resource)
{
    return [
        resource.location,
        resource.checksum,
        resource.uncompressedSize,
        resource.compressedSize,
        resource.binaryOperation,
    ].join("|");
}

function selectWinningDeclaration(declaring)
{
    // Later groups clobber earlier records of the same logical path: the last
    // declaring group owns the record, and every group agreeing with that
    // record is retained as provenance. The owning group leads the list so
    // the resolution's indexName re-resolves to the identical record.
    const winner = declaring[declaring.length - 1];
    const winnerKey = getResourceIdentity(winner.resource);
    const groups = [
        winner.group,
        ...declaring
            .filter((entry) => entry !== winner && getResourceIdentity(entry.resource) === winnerKey)
            .map((entry) => entry.group),
    ];

    return { resource: winner.resource, groups };
}

function normalizeIndexName(value)
{
    const name = String(value ?? "").trim().toLowerCase();

    if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name))
    {
        throw new Error(`Invalid resource index name: ${value}`);
    }

    return name;
}

function createMissingError(message)
{
    const error = new Error(message);

    error.code = "CJS_RESOURCE_NOT_FOUND";
    error.statusCode = 404;

    return error;
}
