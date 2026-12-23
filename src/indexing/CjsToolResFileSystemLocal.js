import { BlueFileUtil, BlueResFileSystemForm, BlueResFileSystemLocal } from "@carbonenginejs/runtime/blue";
import { CjsToolIndexAnswerCatalog } from "./CjsToolIndexAnswerCatalog.js";

/** @typedef {import("@carbonenginejs/runtime/blue").BlueResFileSystemRequest} BlueResFileSystemRequest */

/**
 * The exact-build source a local file system reads through.
 *
 * @typedef {object} CjsToolResFileSystemSource
 * @property {function(string, object): Array<object>} Match Lists the build's
 *   index records by path pattern.
 * @property {function(string): Promise<{bytes: (ArrayBufferView|ArrayBuffer)}>} Fetch
 *   Reads one file's bytes.
 */

/**
 * tools-core's local file system for one exact build: the Node host's implementation of the runtime's
 * `BlueResFileSystemLocal` stub, which a host extends and the orchestrator registers on `blue.paths`, as each
 * file system provides its own files. What the build holds (existence, directories) comes
 * from its index (`CjsToolIndexAnswerCatalog.createIndexFileSystem`); a file's bytes come from the build's `Fetch`.
 *
 * Carbon: BlueResFileSystemLocal (blue/src/BlueResFileSystemLocal.cpp), over an exact build rather than search paths.
 */
export class CjsToolResFileSystemLocal extends BlueResFileSystemLocal
{

    /** The build's `res:` files. */
    static protocols = [ "res" ];

    /** The build's index, as a file system: existence and listings. */
    _index = null;

    /** The exact-build source (`CjsToolIndex.OpenTarget`). */
    _source = null;

    /** The protocol this instance is read under (`res`, or a build protocol, `CjsToolBlueHost`). */
    _protocol = "res";

    /**
     * Creates the file system over one exact-build source, building its index
     * file system from the source's records.
     *
     * @param {CjsToolResFileSystemSource} source
     *   The exact-build source.
     * @param {string} [protocol="res"] The protocol it is read under; a subclass declaring that protocol registers it.
     */
    constructor(source, protocol = "res")
    {
        super();
        this._source = source;
        this._protocol = protocol;
        this._index = CjsToolIndexAnswerCatalog.createIndexFileSystem(source);
    }

    /**
     * Whether the build holds the file.
     * @adapted from the build's index, not search-path folders
     * @param {string} filename Path read under this instance's protocol.
     * @returns {boolean} True when the build's index holds the file.
     */
    FileExists(filename) { return this._index.FileExists(this.ToResPath(filename)); }

    /**
     * Whether the build holds a directory at the path.
     * @adapted from the build's index, not search-path folders
     * @param {string} dir Directory path read under this instance's protocol.
     * @returns {boolean} True when the build's index holds files below it.
     */
    IsDirectory(dir) { return this._index.IsDirectory(this.ToResPath(dir)); }

    /**
     * Adds the entries the build holds in the directory.
     * @adapted from the build's index, not search-path folders
     * @param {string} dir Directory path read under this instance's protocol.
     * @param {Set<string>} results Entry names, added to.
     * @returns {void} The index's answer, which is nothing: the entries are added to `results`.
     */
    GetDirectoryContents(dir, results) { return this._index.GetDirectoryContents(this.ToResPath(dir), results); }

    /**
     * The file's bytes, from the build. A `.red` path reads the `.black` file the build holds, as Carbon's remote file
     * system does (BlueResFileSystemRemote.cpp:38-43).
     * @adapted asynchronous, answering `{ form: "bytes", data }` (IBlueResFileSystem.js), read through the build's
     *   `Fetch`
     * @param {string} resPath Path read under this instance's protocol.
     * @param {BlueResFileSystemRequest} _request The form to answer in, and a signal; unused, since only bytes are
     *   answered.
     * @returns {Promise<{form: string, data: Uint8Array}>} The file's bytes in the `bytes` form.
     * @throws {Error} When the build does not declare the file or it cannot be fetched.
     */
    async GetStreamFromPath(resPath, _request)
    {
        const { bytes } = await this._source.Fetch(BlueFileUtil.substituteBlackForRedInFilename(this.ToResPath(resPath)));
        const data = bytes instanceof Uint8Array ? bytes
            : ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
        return { form: BlueResFileSystemForm.BYTES, data };
    }

    /**
     * No disk path: the build's files are read through its source, not opened from a folder.
     * @adapted the build has no search-path folder to resolve into; `null` is Carbon's false
     * @param {string} _path Res path; unused.
     * @returns {null} Always null.
     */
    ResolvePathW(_path) { return null; }

    /**
     * The build's `res:` path for a path read under this instance's protocol; the build's index and `Fetch` know `res:`
     * only.
     *
     * @param {string} path Path read under this instance's protocol.
     * @returns {string} The path with the protocol prefix replaced by `res:`, or unchanged when it has another prefix
     *   or the protocol is `res`.
     */
    ToResPath(path)
    {
        const value = String(path);
        if (this._protocol === "res") return value;
        const prefix = `${this._protocol}:`;
        return value.toLowerCase().startsWith(prefix) ? `res:${value.slice(prefix.length)}` : value;
    }

}
