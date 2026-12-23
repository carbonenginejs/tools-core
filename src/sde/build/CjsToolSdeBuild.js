import { WriteDerivation } from "../CjsToolSdeDerivations.js";
import { CjsToolSdeTables } from "./CjsToolSdeTables.js";

/** @typedef {import("../CjsToolSdeDatabase.js").CjsToolSdeDatabase} CjsToolSdeDatabase */

/** Writes one profile-assembled table set through the canonical SDE database. */
export class CjsToolSdeBuild
{

    #tables = null;

    /**
     * Creates a SDE build sde build from caller-supplied configuration.
     *
     * @param {CjsToolSdeTables} tables The assembled tables; their profile is the
     *   build's profile.
     * @param {object} [options={}] Build options.
     * @param {string} [options.client] The client the tables were read from, as
     *   provenance.
     * @param {object} [options.context={}] Extra context handed to the profile's
     *   derivations.
     * @param {boolean} [options.allowIncomplete=false] Write even when required
     *   tables are missing.
     * @param {string|object} [options.target] The target being written, checked
     *   against the profile's target, game and provider; `options.identity` is
     *   read when absent.
     * @throws {TypeError} When `tables` is not a `CjsToolSdeTables`, or the target
     *   does not match the profile.
     */
    constructor(tables, options = {})
    {
        if (!(tables instanceof CjsToolSdeTables))
        {
            throw new TypeError("SDE build requires CjsToolSdeTables");
        }

        this.#tables = tables;
        this.profile = tables.profile;
        this.client = NormalizeOptionalText(options.client);
        this.context = options.context && typeof options.context === "object"
            ? options.context
            : {};
        this.allowIncomplete = options.allowIncomplete === true;
        ValidateIdentity(this.profile, options.target ?? options.identity);
    }

    /**
     * Returns immutable metadata describing this completed SDE build.
     *
     * @returns {{target: string, game: string, provider: string, build: string, source: {kind: string, client: string|null, tables: ReadonlyArray<string>}}}
     *   The profile's identity, the exact build, and the client tables it came from.
     * @throws {TypeError} When the tables carry no build (code
     *   `CJS_TOOL_SDE_BUILD_MISSING`).
     */
    Metadata()
    {
        if (this.#tables.build === null)
        {
            const error = new TypeError("SDE build requires the exact client build it was assembled from");

            error.code = "CJS_TOOL_SDE_BUILD_MISSING";
            throw error;
        }

        return {
            target: this.profile.target,
            game: this.profile.game,
            provider: this.profile.provider,
            build: this.#tables.build,
            source: {
                kind: "client-static-data",
                client: this.client,
                tables: this.#tables.tables,
            },
        };
    }

    /**
     * Writes every projected SDE artifact beneath the selected target-rooted
     * build directory.
     *
     * Imports the tables through `ImportTables`, then writes each named
     * derivation the profile produces beside the database file.
     *
     * @param {CjsToolSdeDatabase} database A writable database; anything exposing
     *   `ImportTables` and, for derivations, `filePath`.
     * @returns {Promise<object>} The metadata `ImportTables` stored.
     * @throws {TypeError} When the database has no `ImportTables`, the build is
     *   missing, or a derivation needs a `filePath` the database lacks.
     * @throws {Error} When required tables are missing and incomplete builds are
     *   not allowed (code `CJS_TOOL_SDE_INCOMPLETE`, with `missingTables`).
     */
    async WriteTo(database)
    {
        if (!database || typeof database.ImportTables !== "function")
        {
            throw new TypeError("SDE build requires a database exposing ImportTables()");
        }
        if (!this.allowIncomplete && !this.#tables.IsComplete())
        {
            const missingTables = this.#tables.MissingTables();
            const error = new Error(`SDE build is missing required tables: ${missingTables.join(", ")}`);

            error.code = "CJS_TOOL_SDE_INCOMPLETE";
            error.missingTables = missingTables;
            throw error;
        }

        const { build, ...tables } = this.#tables.ToSdeData();
        const metadata = this.Metadata();
        const imported = await database.ImportTables(tables, metadata);
        const derivations = await this.profile.RunDerivations({
            ...this.context,
            database,
            metadata,
            profile: this.profile,
            tables,
        });

        if (derivations.length && !database.filePath)
        {
            throw new TypeError("Named SDE derivations require a database filePath");
        }

        for (const derivation of derivations)
        {
            await WriteDerivation(
                database.filePath,
                derivation.name,
                derivation.document,
                metadata,
            );
        }

        void build;
        return imported;
    }

    /**
     * Returns the stable cache key for this target, build, and profile.
     *
     * @param {string} [version="v1"] The database version token.
     * @returns {{target: string, build: string|null, name: string, version: string, extension: string}}
     *   The fields `CjsToolCache.GetCustomPath` takes.
     */
    CachePathKey(version = "v1")
    {
        return {
            target: this.profile.target,
            build: this.#tables.build,
            name: "sde",
            version,
            extension: "sqlite",
        };
    }

}

function ValidateIdentity(profile, value)
{
    if (value === undefined || value === null) return;

    const identity = typeof value === "string" ? { target: value } : value;
    const target = String(identity?.target ?? identity?.id ?? "").trim().toLowerCase();

    if (target !== profile.target)
    {
        throw new TypeError(`SDE build profile ${profile.target} cannot write target ${target}`);
    }
    if (identity.game !== undefined
        && String(identity.game).trim().toLowerCase() !== profile.game.toLowerCase())
    {
        throw new TypeError(`SDE build target ${target} does not use game ${identity.game}`);
    }
    if (identity.provider !== undefined
        && String(identity.provider).trim().toLowerCase() !== profile.provider)
    {
        throw new TypeError(`SDE build target ${target} does not use provider ${identity.provider}`);
    }
}

function NormalizeOptionalText(value)
{
    if (value === undefined || value === null) return null;

    const text = String(value).trim();

    return text || null;
}
