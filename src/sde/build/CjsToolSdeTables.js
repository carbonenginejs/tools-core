import { CjsToolSdeBuildProfile } from "./CjsToolSdeBuildProfile.js";

/** @typedef {import("../../utils.js").JsonValue} JsonValue */

/** Assembles decoded and projected SDE tables for one exact target build. */
export class CjsToolSdeTables
{

    #tables = null;

    /**
     * Creates a SDE build sde tables from caller-supplied configuration.
     *
     * @param {CjsToolSdeBuildProfile} profile The profile naming the tables.
     * @param {object} [options={}] Assembly options.
     * @param {number|string|null} [options.build] The exact client build, held as a
     *   string.
     * @throws {TypeError} When `profile` is not a `CjsToolSdeBuildProfile`, or the
     *   build is not all digits (code `CJS_TOOL_SDE_BUILD_INVALID`).
     */
    constructor(profile, options = {})
    {
        if (!(profile instanceof CjsToolSdeBuildProfile))
        {
            throw new TypeError("SDE tables require a CjsToolSdeBuildProfile");
        }

        this.profile = profile;
        this.build = NormalizeBuild(options.build);
        this.#tables = new Map();
    }

    /**
     * Returns the names of every decoded table currently held by the build.
     *
     * @returns {ReadonlyArray<string>} The table names, in the order they were added.
     */
    get tables()
    {
        return Object.freeze([ ...this.#tables.keys() ]);
    }

    /**
     * Adds one decoded source table without applying public projections.
     *
     * A table added again replaces the earlier one.
     *
     * @param {string} table A table the profile supplies.
     * @param {Object<string, Object<string, JsonValue>>|Map<string, Object<string, JsonValue>>} records Decoded records keyed by ID.
     * @returns {CjsToolSdeTables} This instance, for chaining.
     * @throws {TypeError} When the profile does not supply the table (code
     *   `CJS_TOOL_SDE_TABLE_UNKNOWN`) or the records are not an object (code
     *   `CJS_TOOL_SDE_RECORDS_INVALID`).
     */
    AddDecodedTable(table, records)
    {
        const source = this.profile.GetSource(table);

        if (!source)
        {
            const error = new TypeError(`Unknown SDE table for target ${this.profile.target}: ${table}`);

            error.code = "CJS_TOOL_SDE_TABLE_UNKNOWN";
            throw error;
        }
        if (!records || typeof records !== "object")
        {
            const error = new TypeError(`SDE table ${table} requires decoded records`);

            error.code = "CJS_TOOL_SDE_RECORDS_INVALID";
            throw error;
        }

        this.#tables.set(
            source.table,
            records instanceof Map ? Object.fromEntries(records) : records,
        );

        return this;
    }

    /**
     * Returns one decoded source table by its canonical name.
     *
     * @param {string} table The table name.
     * @returns {Object<string, Object<string, JsonValue>>|null} The decoded records, or null when not added.
     */
    GetTable(table)
    {
        return this.#tables.get(String(table)) ?? null;
    }

    /**
     * Returns required source-table names that have not yet been supplied.
     *
     * @returns {Array<string>} The missing table names, in declaration order.
     */
    MissingTables()
    {
        return this.profile.ListSources()
            .filter(source => source.required && !this.#tables.has(source.table))
            .map(source => source.table);
    }

    /**
     * Reports whether every source table required by this profile is present.
     *
     * @returns {boolean} True when no required table is missing.
     */
    IsComplete()
    {
        return this.MissingTables().length === 0;
    }

    /**
     * Builds the neutral input object consumed by SDE projection functions.
     *
     * @returns {object} `build`, plus each added table by name.
     */
    ToSdeData()
    {
        return { build: this.build, ...Object.fromEntries(this.#tables) };
    }

    /**
     * Returns unresolved source descriptors required to complete this build.
     *
     * Only sources with a client path are listed.
     *
     * @returns {Array<object>} The frozen descriptors still to be read.
     */
    PendingSources()
    {
        return this.profile.ListSources()
            .filter(source => source.required && source.path && !this.#tables.has(source.table));
    }

}

function NormalizeBuild(value)
{
    if (value === undefined || value === null) return null;

    const build = String(value).trim();

    if (!/^\d+$/u.test(build))
    {
        const error = new TypeError(`SDE tables require an exact numeric build, not ${value}`);

        error.code = "CJS_TOOL_SDE_BUILD_INVALID";
        throw error;
    }

    return build;
}
