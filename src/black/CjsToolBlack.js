import { CjsBlackFormat } from "@carbonenginejs/runtime/blue/formats/black";
// Black struct lists take their layouts from the registered runtime classes
// (Tr2Effect.constParameters and the like), so every class family must be
// registered before a read; the formats alone register none of them. The
// root module leaves out the character layer, whose classes (WodPlaceableRes
// and the other Incarna resources) shipped files name too.
import "@carbonenginejs/runtime";
import "@carbonenginejs/runtime/character";
import * as utils from "../utils.js";

/** @typedef {import("../indexing/CjsToolIndexSource.js").CjsToolIndexSource} CjsToolIndexSource */

/**
 * Front-facing Black (`.black`) resource reader: fetch through an index
 * source, then parse.
 *
 * Reads with the classes the installed runtime registers; there is no
 * per-EVE-build schema. An object whose class is not registered, a member its
 * class does not persist, or a struct list whose records do not fit the
 * member's layout fails the read with an `IRootReaderException`.
 */
export class CjsToolBlack
{

    /**
     * Reads Black bytes into JSON-compatible public payload data. Static
     * helpers use camelCase by convention.
     *
     * @param {ArrayBuffer|ArrayBufferView} bytes Raw Black file bytes.
     * @param {object} [options] Per-call `CjsBlackFormat` read options.
     * @returns {object} Plain JSON-compatible payload data.
     */
    static readJson(bytes, options = {})
    {
        return CjsBlackFormat.toJSON(CjsBlackFormat.readPayload(bytes, options));
    }

    /**
     * Fetches one Black resource through an opened index source and reads it
     * into JSON-compatible public payload data.
     *
     * @param {CjsToolIndexSource} source Opened cached resource source.
     * @param {string} logicalPath Exact `res:/`-scheme logical path to a `.black` resource.
     * @param {object} [options] `fetch` (source.Fetch options) and `read` (CjsBlackFormat read options).
     * @returns {Promise<object>} Plain JSON-compatible payload data.
     * @throws {TypeError} When `source` has no `Fetch`, or `options` is not an object.
     */
    static async fetchJson(source, logicalPath, options = {})
    {
        if (!source || typeof source.Fetch !== "function")
        {
            throw new TypeError("CjsToolBlack.fetchJson requires an opened index source");
        }

        utils.requireObject(options, "CjsToolBlack.fetchJson options");

        const file = await source.Fetch(logicalPath, options.fetch ?? {});

        return CjsToolBlack.readJson(file.bytes, options.read ?? {});
    }

    /**
     * Returns whether a logical or file path names a `.black` resource.
     *
     * @param {string} path Logical or file path to test.
     * @returns {boolean} True for a case-insensitive `.black` extension.
     */
    static isBlackPath(path)
    {
        return /\.black$/iu.test(String(path ?? ""));
    }

}
