import { BlueResFileSystemRemote, BluePaths, RemoteFileCache } from "@carbonenginejs/runtime/blue";
import { normalizeLogicalPath } from "./CjsToolIndexEntry.js";

/** @typedef {import("./CjsToolIndexSource.js").CjsToolIndexSource} CjsToolIndexSource */
/** @typedef {import("./CjsToolIndexOverlaySource.js").CjsToolIndexOverlaySource} CjsToolIndexOverlaySource */

const MAX_RES_PATH_INSERT_PATHS = 4096;

/** Immutable target/build answers derived from one composed resource view. */
export class CjsToolIndexAnswerCatalog
{

    #paths = null;

    #pathSet = null;

    #hullInserts = null;

    #bluePaths = null;

    /**
     * Snapshots normalized resource paths and derives immutable answer-category
     * indexes.
     *
     * The build's paths service is composed as Carbon's client composes it
     * (ResourceLoading.cpp): a RemoteFileCache over this build's index,
     * registered on a BluePaths as a remote file system. Resource path inserts
     * are decided by its FileExists, as Carbon's SOF asks BePaths
     * (EveSOFDNA.cpp:11-14). One per exact build, since a host serves several.
     *
     * @param {CjsToolIndexSource|CjsToolIndexOverlaySource} source
     *   The exact-build source, such as a `CjsToolIndexOverlaySource`; its
     *   `target`, `game`, `provider`, `buildRef`, `build` and `client` are
     *   copied when present.
     * @throws {TypeError} When the source has no `Match` method.
     */
    constructor(source)
    {
        if (!source || typeof source.Match !== "function")
        {
            throw new TypeError("Index answer catalog requires a source with Match(pattern)");
        }

        const entries = source.Match("res:/**", { root: "res" });
        const paths = new Set(entries.map(item => normalizeLogicalPath(item.logicalPath)));

        this.target = source.target ?? null;
        this.game = source.game ?? null;
        this.provider = source.provider ?? null;
        this.buildRef = source.buildRef ?? source.build ?? null;
        this.build = source.build ?? null;
        this.client = source.client ?? null;
        this.#paths = Object.freeze([...paths].sort((left, right) => left.localeCompare(right)));
        this.#pathSet = paths;
        this.#hullInserts = new Map();
        this.#bluePaths = CreateBluePaths(entries);

        Object.freeze(this);
    }

    /**
     * An exact build's index as a res file system, as this catalog composes its own paths (`CreateBluePaths`): what
     * the build holds, for existence and listings. `CjsToolResFileSystemLocal` answers those through it.
     * @param {{ Match: function(string, object): Array<object> }} source The exact-build source.
     * @returns {BlueResFileSystemRemote} The index's file system.
     */
    static createIndexFileSystem(source)
    {
        return CreateIndexFileSystem(source.Match("res:/**", { root: "res" }));
    }

    /**
     * Checks the composed exact-build view for one logical resource.
     *
     * @param {string} logicalPath Logical path; `res:/` when it has no root.
     * @returns {boolean} True when the view holds the path.
     * @throws {Error} When the path is empty or unsafe.
     */
    Has(logicalPath)
    {
        return this.#pathSet.has(normalizeLogicalPath(logicalPath));
    }

    /**
     * Lists the complete composed res:/ view for transitional clients.
     *
     * @returns {ReadonlyArray<string>} Every normalized `res:/` path, sorted,
     *   frozen.
     */
    ListResFiles()
    {
        return this.#paths;
    }

    /**
     * Lists indexed billboard resources as complete res:/ paths.
     *
     * @returns {ReadonlyArray<string>} Paths under `res:/video/billboards/`,
     *   sorted, frozen.
     */
    ListBillboards()
    {
        return this.#Select(path => path.startsWith("res:/video/billboards/"));
    }

    /**
     * Describes one indexed resource path and its immediate children.
     *
     * A file describes itself; a directory lists its direct children, a
     * directory child winning over a file of the same name.
     *
     * @param {string} [value=""] `res:/` path; empty, `/` or `res:/` means the
     *   root.
     * @returns {{name: string, path: string, type: string, children?: ReadonlyArray<{name: string, path: string, type: string}>}}
     *   The frozen entry: `type` is `file` or `directory`, and a directory
     *   carries its children sorted by name.
     * @throws {TypeError} When the path is not under `res:/`.
     * @throws {Error} When nothing is indexed at or below the path (status
     *   404).
     */
    DescribeResourcePath(value = "")
    {
        const path = NormalizeResourcePath(value);

        if (this.#pathSet.has(path))
        {
            return Object.freeze({
                name: path.slice(path.lastIndexOf("/") + 1),
                path,
                type: "file",
            });
        }

        const prefix = path === "res:/" ? path : `${path}/`;
        const childrenByName = new Map();

        for (const candidate of this.#paths)
        {
            if (!candidate.startsWith(prefix))
            {
                continue;
            }

            const relative = candidate.slice(prefix.length);
            const separator = relative.indexOf("/");
            const name = separator < 0 ? relative : relative.slice(0, separator);
            const type = separator < 0 ? "file" : "directory";
            const existing = childrenByName.get(name);

            if (!existing || type === "directory")
            {
                childrenByName.set(name, Object.freeze({
                    name,
                    path: `${prefix}${name}`,
                    type,
                }));
            }
        }

        if (childrenByName.size === 0)
        {
            const error = new Error(`Resource path not found: ${path}`);

            error.statusCode = 404;
            throw error;
        }

        return Object.freeze({
            name: path === "res:/" ? "res" : path.slice(path.lastIndexOf("/") + 1),
            path,
            type: "directory",
            children: Object.freeze([...childrenByName.values()]
                .sort((left, right) => left.name.localeCompare(right.name))),
        });
    }

    /**
     * Lists indexed nebula declarations that reference cube environments.
     *
     * @returns {ReadonlyArray<string>} `.black` paths containing `_cube`,
     *   sorted, frozen.
     */
    ListNebulas()
    {
        return this.#Select(path => path.includes("_cube") && path.endsWith(".black"));
    }

    /**
     * Lists indexed base, blur, and reflection cubes used by nebula declarations.
     *
     * @returns {ReadonlyArray<string>} Paths ending `_cube`, `_cube_blur` or
     *   `_cube_refl` with a `.dds` or `.png` extension, sorted, frozen.
     */
    ListCubes()
    {
        return this.#Select(path => /_cube(?:_blur|_refl)?[.](?:dds|png)$/u.test(path));
    }

    /** Lists inserted resource profiles proven to exist for one SOF hull. */
    /**
     * Lists the resource path inserts a hull's textures can take.
     *
     * Carbon has no such list: it rewrites each hull texture path on its own
     * (EveSOFDNA::ModifyTextureResPath, EveSOFDNA.cpp:945-1000), for the
     * textures of every mesh area and instanced mesh of the hull (EveSOF.cpp
     * :835-841, :2488-2491). An insert is listed here when that rewrite would
     * change at least one of the hull's texture paths - a folder beside the
     * texture holding the inserted file. The textures decide, not the hull's
     * name: gc1_t2b is textured from gc1_base and gc1_t2a files.
     *
     * @param {string} hull SOF hull name, the cache key.
     * @param {string[]} texturePaths The hull's texture res paths (HullTextureResPaths).
     * @returns {readonly string[]} Insert names, sorted.
     */
    ListHullResPathInserts(hull, texturePaths)
    {
        const hullName = normalizeName(hull, "SOF hull");
        const cached = this.#hullInserts.get(hullName);

        if (cached)
        {
            return cached;
        }

        const inserts = new Set();

        for (const path of texturePaths)
        {
            const texturePath = normalizeLogicalPath(path);
            const separator = texturePath.lastIndexOf("/");

            if (separator < 0)
            {
                continue;
            }

            const folder = texturePath.slice(0, separator);

            for (const name of this.#bluePaths.GetDirectoryContents(folder))
            {
                if (inserts.has(name) || !this.#bluePaths.IsDirectory(`${folder}/${name}`))
                {
                    continue;
                }

                const insertedPath = InsertedResPath(texturePath, name);

                if (insertedPath !== null && this.#bluePaths.FileExists(insertedPath))
                {
                    inserts.add(name);
                }
            }
        }

        // `none` is Carbon's word for "no insert", so a folder of that name
        // could never be asked for and listing it would offer a choice that
        // does nothing. `base` is not a Carbon concept, so it is an ordinary
        // folder name and a hull shipping one deserves to have it listed.
        inserts.delete("none");

        const result = Object.freeze([...inserts].sort((left, right) => left.localeCompare(right)));

        this.#hullInserts.set(hullName, result);

        return result;
    }

    /**
     * Resolves caller-supplied SOF paths against one selected insert.
     *
     * Each path becomes its inserted variant when that file exists in the
     * build, and stays as it is otherwise; the insert `none` keeps every path.
     *
     * @param {string} hull SOF hull name; validated, not used to select.
     * @param {string} insert Resource path insert name.
     * @param {Array<string>} paths Res paths to resolve; at most 4096.
     * @returns {ReadonlyArray<string>} The normalized resolved paths, in input
     *   order, frozen.
     * @throws {TypeError} When the hull or insert is not one safe path segment,
     *   `paths` is not an array or is too long, or a path is not a non-empty
     *   string.
     */
    ResolveHullResPathInserts(hull, insert, paths)
    {
        normalizeName(hull, "SOF hull");
        const insertName = normalizeName(insert, "resource path insert");

        if (!Array.isArray(paths))
        {
            throw new TypeError("Resource path insert paths must be an array");
        }

        if (paths.length > MAX_RES_PATH_INSERT_PATHS)
        {
            throw new TypeError(
                `Resource path insert request cannot exceed ${MAX_RES_PATH_INSERT_PATHS} paths`,
            );
        }

        return Object.freeze(paths.map((path, index) =>
        {
            if (typeof path !== "string" || !path.trim())
            {
                throw new TypeError(
                    `Resource path insert path at index ${index} must be a non-empty string`,
                );
            }

            const originalPath = normalizeLogicalPath(path);

            // `none` only. It is the one value Carbon gives meaning to — a DNA
            // `respathinsert=none` clears whatever the faction asked for — and
            // it is therefore the one value that cannot also name a folder.
            //
            // `base` used to be here beside it, and was ours. Carbon has never
            // heard of it, so a hull that genuinely shipped a `base/` insert
            // folder was unaskable through this route for no reason anyone
            // could have found. Nothing else changes by removing it: an insert
            // naming a folder that does not exist already falls back to the
            // original path.
            if (insertName === "none")
            {
                return originalPath;
            }

            const insertedPath = InsertedResPath(originalPath, insertName);

            return insertedPath !== null && this.#bluePaths.FileExists(insertedPath) ? insertedPath : originalPath;
        }));
    }

    /**
     * Returns an immutable subset of catalog paths accepted by a predicate.
     *
     * @param {function(string): boolean} predicate Test for one normalized
     *   path.
     * @returns {ReadonlyArray<string>} The accepted paths, sorted, frozen.
     */
    #Select(predicate)
    {
        return Object.freeze(this.#paths.filter(predicate));
    }

}

function normalizeName(value, label)
{
    const name = String(value ?? "").trim().toLowerCase();

    if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name))
    {
        throw new TypeError(`${label} must be one safe path segment`);
    }

    return name;
}

function NormalizeResourcePath(value)
{
    const path = String(value ?? "").trim().replaceAll("\\", "/");

    if (!path || path === "/" || path.toLowerCase() === "res:/")
    {
        return "res:/";
    }

    const logicalPath = normalizeLogicalPath(path);

    if (!logicalPath.startsWith("res:/"))
    {
        throw new TypeError("Resource directory path must use the res:/ root");
    }

    return logicalPath;
}

/**
 * Where Carbon's texture rewrite would look for an insert's variant, or null
 * when the path cannot take one (EveSOFDNA.cpp:976-990): the insert as a
 * folder beside the file, and `_<insert>` before the file's last underscore -
 * `gc1/gc1_t2a_m.dds` with `navy` is `gc1/navy/gc1_t2a_navy_m.dds`. Paths
 * outside res:/ and in effect folders are left alone, as this route always has.
 *
 * @param {string} logicalPath A normalized res path.
 * @param {string} insert The insert name.
 * @returns {string|null} The inserted path.
 */
function InsertedResPath(logicalPath, insert)
{
    if (!logicalPath.startsWith("res:/") || HasIgnoredEffectFolder(logicalPath))
    {
        return null;
    }

    const separator = logicalPath.lastIndexOf("/");
    const fileName = logicalPath.slice(separator + 1);
    const suffix = fileName.lastIndexOf("_");

    if (separator < 0 || suffix < 1)
    {
        return null;
    }

    return `${logicalPath.slice(0, separator + 1)}${insert}/${fileName.slice(0, suffix)}_${insert}${fileName.slice(suffix)}`;
}

/**
 * The texture res paths Carbon's rewrite touches for one hull record: every
 * mesh area's textures (EveSOF.cpp:835-841) and every instanced mesh's
 * (:2488-2491). A texture map is `{ name: { resFilePath } }`, Carbon's std::map.
 *
 * @param {object|null} hull A SOF hull record, as GetHullAsync returns it.
 * @returns {string[]} Its texture paths, without duplicates.
 */
export function HullTextureResPaths(hull)
{
    const paths = new Set();

    if (!hull)
    {
        return [];
    }

    const add = textures =>
    {
        for (const texture of Object.values(textures ?? {}))
        {
            if (texture?.resFilePath) paths.add(texture.resFilePath);
        }
    };

    for (const areas of [ hull.opaqueAreas, hull.decalAreas, hull.transparentAreas, hull.additiveAreas, hull.distortionAreas ])
    {
        for (const area of areas ?? []) add(area.textures);
    }
    for (const mesh of hull.instancedMeshes ?? []) add(mesh.textures);

    return [ ...paths ];
}

function HasIgnoredEffectFolder(logicalPath)
{
    const segments = logicalPath.slice(logicalPath.indexOf(":/") + 2).split("/");

    return segments.includes("effect") || segments.includes("effects");
}

/**
 * The build's paths service: its index entries as a RemoteFileCache index -
 * Carbon's four columns, res path, stored name, md5, size (RemoteFileCache.cpp
 * :328-377) - registered on a BluePaths through a remote file system. The
 * composed entries already carry overlay precedence, so they make one index.
 *
 * Registered for existence only, as the WebGPU demo composes it: the cache is
 * not installed with SetRemoteFileCache, because that would make
 * FileExistsLocally ask a local byte store this catalog does not have.
 */
function CreateBluePaths(entries)
{
    const bluePaths = new BluePaths();

    bluePaths.RegisterFileSystem(CreateIndexFileSystem(entries));

    return bluePaths;
}

/** The entries as a RemoteFileCache index (Carbon's four columns), as a remote file system. */
function CreateIndexFileSystem(entries)
{
    const lines = entries.map(entry => [
        normalizeLogicalPath(entry.logicalPath),
        entry.location ?? "",
        entry.checksum ?? "",
        entry.uncompressedSize ?? 0,
    ].join(","));
    const remoteFileCache = new RemoteFileCache();

    remoteFileCache.AddFileIndex(lines.join("\n"));

    return new BlueResFileSystemRemote(remoteFileCache);
}
