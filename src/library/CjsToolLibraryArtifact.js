import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";

/** @typedef {import("../utils.js").JsonValue} JsonValue */

/** Writes one canonical JSON library and its deterministic gzip sibling. */
export class CjsToolLibraryArtifact
{

    /**
     * Serializes a library deterministically as newline-terminated UTF-8 JSON
     * bytes.
     *
     * @param {JsonValue} value JSON-serializable library value.
     * @param {object} [options={}] Encoding options.
     * @param {boolean} [options.compact=false] Omits indentation; otherwise the
     *   JSON is indented by two spaces.
     * @returns {Uint8Array} UTF-8 JSON bytes ending in a newline.
     */
    static encode(value, { compact = false } = {})
    {
        const text = `${JSON.stringify(value, null, compact ? 0 : 2)}\n`;

        return new TextEncoder().encode(text);
    }

    /**
     * Produces deterministic gzip bytes by fixing the archive timestamp.
     *
     * The gzip header's modification time is written as zero, so the same
     * input and level always give the same bytes.
     *
     * @param {Uint8Array} jsonBytes Bytes to compress, normally from `encode`.
     * @param {object} [options={}] Compression options.
     * @param {number} [options.gzipLevel=9] Gzip compression level.
     * @returns {Buffer} Gzip bytes.
     */
    static compress(jsonBytes, { gzipLevel = 9 } = {})
    {
        return gzipSync(jsonBytes, {
            level: gzipLevel,
            mtime: 0,
        });
    }

    /**
     * Writes a JSON library and its deterministic gzip companion to resolved
     * artifact paths.
     *
     * Each file is replaced atomically (temporary file, then rename), but the
     * pair is not: the two replacements are independent, so a crash between
     * them can leave a JSON and a gzip that describe different libraries.
     *
     * @param {string} filePath JSON output path; the gzip is written beside it
     *   as `<filePath>.gz`.
     * @param {JsonValue} value JSON-serializable library value.
     * @param {object} [options={}] Options passed to `encode` and `compress`.
     * @param {boolean} [options.compact=false] Omits JSON indentation.
     * @param {number} [options.gzipLevel=9] Gzip compression level.
     * @returns {Promise<{jsonPath: string, gzipPath: string, jsonBytes: number, gzipBytes: number}>}
     *   The frozen resolved paths and byte sizes of both files.
     * @throws {TypeError} When `filePath` does not end in `.json`.
     */
    static async write(filePath, value, options = {})
    {
        const jsonPath = path.resolve(filePath);

        if (path.extname(jsonPath).toLowerCase() !== ".json")
        {
            throw new TypeError(`Library artifact path must end in .json: ${filePath}`);
        }

        const gzipPath = `${jsonPath}.gz`;
        const json = this.encode(value, options);
        const gzip = this.compress(json, options);

        await Promise.all([
            WriteReplace(jsonPath, json),
            WriteReplace(gzipPath, gzip),
        ]);

        return Object.freeze({
            jsonPath,
            gzipPath,
            jsonBytes: json.byteLength,
            gzipBytes: gzip.byteLength,
        });
    }

}

async function WriteReplace(filePath, bytes)
{
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;

    try
    {
        await fs.writeFile(temporary, bytes, { flag: "wx" });

        try
        {
            await fs.rename(temporary, filePath);
        }
        catch (error)
        {
            if (![ "EEXIST", "EPERM" ].includes(error?.code))
            {
                throw error;
            }

            await fs.rm(filePath, { force: true });
            await fs.rename(temporary, filePath);
        }
    }
    finally
    {
        await fs.rm(temporary, { force: true });
    }
}
