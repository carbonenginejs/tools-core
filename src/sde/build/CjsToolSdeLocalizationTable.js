const ENTRY_PATTERN = /I(\d+)\n\(V([^\n]*)\n/gu;

/**
 * Indexes one client localization pickle.
 *
 * The client writes **protocol 0**, a line-oriented text pickle this reader
 * scans without materializing the object graph.
 */
export class CjsToolSdeLocalizationTable
{
    #labels = null;

    /**
     * Creates a SDE build sde localization table from caller-supplied
     * configuration.
     *
     * @param {Map<number, string>} labels Label text by label ID.
     */
    constructor(labels)
    {
        this.#labels = labels;
    }

    /**
     * Number of labels in the table.
     *
     * @returns {number} The label count.
     */
    get size()
    {
        return this.#labels.size;
    }

    /**
     * Resolves one label exactly as the client table stores it.
     *
     * @param {number|string|null|undefined} labelId The label ID.
     * @returns {string|null} The text, or null when the ID is absent or unknown.
     */
    Get(labelId)
    {
        if (labelId === null || labelId === undefined) return null;

        return this.#labels.get(Number(labelId)) ?? null;
    }

    /**
     * Resolves and normalizes one label for an export comparison or join.
     *
     * @param {number|string|null|undefined} labelId The label ID.
     * @returns {string|null} The text as `normalize` gives it, or null.
     */
    GetNormalized(labelId)
    {
        return CjsToolSdeLocalizationTable.normalize(this.Get(labelId));
    }

    /**
     * Reports identifiers this table cannot resolve.
     *
     * Null and undefined IDs are skipped.
     *
     * @param {Iterable<number|string|null|undefined>} labelIds The label IDs to check.
     * @returns {Array<number>} The unknown IDs, as numbers, in input order.
     */
    Missing(labelIds)
    {
        const missing = [];

        for (const labelId of labelIds)
        {
            if (labelId === null || labelId === undefined) continue;
            if (!this.#labels.has(Number(labelId))) missing.push(Number(labelId));
        }

        return missing;
    }

    /**
     * Builds a label table from the client's protocol-0 pickle.
     *
     * @param {Uint8Array|ArrayBuffer} bytes The pickle's bytes.
     * @returns {CjsToolSdeLocalizationTable} The table.
     * @throws {Error} When no entry is found (code `CJS_SDE_LOCALIZATION_EMPTY`).
     */
    static fromBytes(bytes)
    {
        const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

        const text = new TextDecoder("latin1").decode(view);
        const labels = new Map();

        for (const match of text.matchAll(ENTRY_PATTERN))
        {
            labels.set(Number(match[1]), DecodeRawUnicodeEscape(match[2]));
        }

        if (labels.size === 0)
        {
            const error = new Error(
                "No localization entries found. This reader understands the protocol-0 "
                + "`I<id>\\n(V<text>\\n` shape and nothing else."
            );

            error.code = "CJS_SDE_LOCALIZATION_EMPTY";
            throw error;
        }

        return new CjsToolSdeLocalizationTable(labels);
    }

    /**
     * Normalizes label text in the same form used for export comparisons.
     *
     * CRLF becomes LF and the text is trimmed.
     *
     * @param {string|null|undefined} text The label text.
     * @returns {string|null} The normalized text, or null when it is absent or empty.
     */
    static normalize(text)
    {
        if (text === null || text === undefined) return null;

        const normalized = String(text).replace(/\r\n/gu, "\n").trim();

        return normalized === "" ? null : normalized;
    }
}

function DecodeRawUnicodeEscape(raw)
{
    if (!raw.includes("\\")) return raw;

    return raw.replace(/\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})|\\(.)/gu, (_match, unicode, hex, simple) =>
    {
        if (unicode !== undefined) return String.fromCharCode(parseInt(unicode, 16));
        if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));

        switch (simple)
        {
            case "n": return "\n";
            case "r": return "\r";
            case "t": return "\t";
            case "\\": return "\\";
            case "'": return "'";
            default: return simple;
        }
    });
}

export default CjsToolSdeLocalizationTable;
