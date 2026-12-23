import fs from "node:fs/promises";
import path from "node:path";
import { CjsJsonlFormat } from "@carbonenginejs/runtime/resource/formats/jsonl";
import { Readable } from "node:stream";

import Database from "better-sqlite3";
import unzipper from "unzipper";
import * as utils from "../utils.js";
import { RunDerivations } from "./CjsToolSdeDerivations.js";
import { CreateQueryIndexes, HasQueryIndexes } from "./CjsToolSdeQueryIndexes.js";

/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * An open better-sqlite3 database handle. better-sqlite3 ships no type
 * declarations, so only the members tools-core calls are named.
 *
 * @typedef {object} BetterSqlite3Database
 * @property {function(string): object} prepare Compiles one SQL statement, whose `run`, `get`, `all` and
 *   `iterate` execute it.
 * @property {function(string): BetterSqlite3Database} exec Runs SQL that returns no rows.
 * @property {function(string): unknown} pragma Runs one PRAGMA and answers its result.
 * @property {function(function(...Array<object>): number): function(...Array<object>): number} transaction
 *   Wraps a function so that each call runs in one transaction; the wrapper takes the same arguments and
 *   answers the same result. The functions tools-core wraps take no argument or one array of records, and
 *   answer a count of rows written.
 * @property {function(string, object, function(string, number): number): BetterSqlite3Database} function
 *   Registers a user-defined SQL function under a name, with its options; the one tools-core registers takes
 *   a text and an integer and answers an integer.
 * @property {function(): BetterSqlite3Database} close Closes the database.
 */

/**
 * One file of an unzipper `Parse` stream: a readable stream of the file's
 * bytes. unzipper ships no type declarations, so only the members used here
 * are named. `autodrain` discards the bytes; its result is not used.
 *
 * @typedef {Readable & {path: string, autodrain: function(): void}} UnzipperEntry
 */

/**
 * One stored row as `CjsToolSdeTable` answers it.
 *
 * @typedef {object} CjsToolSdeTableRecord
 * @property {string} table The table name.
 * @property {string} id The row's key, as a string.
 * @property {Object<string, JsonValue>} payload The row as stored.
 */

const DATABASE_SCHEMA = "carbon.sde.sqlite";
const DATABASE_VERSION = 1;
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;
const TableNamePattern = /^[A-Za-z0-9_]+$/u;
const FieldNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const RECORD_ORDER = "CASE WHEN record_id NOT GLOB '*[^0-9]*' "
    + "THEN 0 ELSE 1 END, CAST(record_id AS INTEGER), record_id";
const LOCALIZED_FIELDS = new Set([ "name", "description", "displayName", "quote", "quoteAuthor" ]);

/** Exact-build SQLite store for every table in an official EVE SDE archive. */
export class CjsToolSdeDatabase
{

    #database = null;

    #readOnly = null;

    /**
     * Creates a SDE repository sde database from caller-supplied configuration.
     *
     * Wraps a handle that is already open; `open`, `refresh` and `create` are
     * the ways to obtain one.
     *
     * @param {BetterSqlite3Database} database An open better-sqlite3 handle.
     * @param {string} filePath The database file, stored resolved.
     * @param {boolean} readOnly Whether imports are refused.
     */
    constructor(database, filePath, readOnly)
    {
        this.#database = database;
        this.filePath = path.resolve(filePath);
        this.#readOnly = readOnly;
    }

    /**
     * Opens an existing database and verifies the tools-core schema.
     *
     * @param {string} filePath The database file.
     * @param {object} [options={}] Open options.
     * @param {boolean} [options.readOnly=true] Open read-only; a read-only open
     *   also requires the file to exist.
     * @returns {Promise<CjsToolSdeDatabase>} The open database; the caller closes it.
     * @throws {Error} When the database version or schema is not the one this
     *   package writes.
     */
    static async open(filePath, options = {})
    {
        const readOnly = options.readOnly !== false;
        const database = OpenDatabase(filePath, { readOnly });
        const result = new this(database, filePath, readOnly);

        try
        {
            await result.#Verify();

            return result;
        }
        catch (error)
        {
            await result.Close();
            throw error;
        }
    }

    /**
     * Reopens a prepared database writable and recomputes what is derived.
     *
     * The rows are not touched — this rebuilds only the query indexes and the
     * derivation artifacts, both of which are functions of rows already
     * committed. It exists because those two things change on our schedule
     * rather than the source's: a new derivation, or a corrected one, would
     * otherwise mean re-acquiring an archive that has not changed to recover
     * an answer already computable from what is on disk.
     *
     * @param {string} filePath the prepared database file
     * @returns {Promise<CjsToolSdeDatabase>} open and writable; the caller closes it
     */
    static async refresh(filePath)
    {
        const database = OpenDatabase(filePath, { readOnly: false });
        const result = new this(database, filePath, false);

        try
        {
            await result.#Verify();
            result.#Index();
            await result.#Derive();

            return result;
        }
        catch (error)
        {
            await result.Close();
            throw error;
        }
    }

    /**
     * Creates or opens a writable database ready for an atomic archive import.
     *
     * Creates the parent directory and the schema tables when they are missing.
     *
     * @param {string} filePath The database file.
     * @returns {Promise<CjsToolSdeDatabase>} The open, writable database; the
     *   caller closes it.
     */
    static async create(filePath)
    {
        const resolved = path.resolve(filePath);

        await fs.mkdir(path.dirname(resolved), { recursive: true });

        const database = OpenDatabase(resolved);
        const result = new this(database, resolved, false);

        try
        {
            await result.#Initialize();

            return result;
        }
        catch (error)
        {
            await result.Close();
            throw error;
        }
    }

    /**
     * Replaces the current contents from one exact-build official JSONL ZIP.
     *
     * Every `.jsonl` entry becomes a table, in one transaction. After it commits
     * the query indexes are created and the derivations run.
     *
     * @param {Uint8Array|ArrayBuffer|Readable|ReadableStream} input The ZIP bytes
     *   or a readable body.
     * @param {object} [options={}] The metadata to store.
     * @param {number|string} options.build The exact build.
     * @param {string} [options.target="eve"] The target identity.
     * @param {string} [options.game="Eve"] The game, as provenance.
     * @param {string} [options.provider="ccp"] The provider, as provenance.
     * @param {string} [options.releaseDate] The release date.
     * @param {string|object} [options.source] The archive URL, or a source description.
     * @returns {Promise<object>} The frozen stored metadata, with `tables` listing
     *   each table's `name` and `rowCount` in name order.
     * @throws {Error} When the database is read-only, a table repeats, or the
     *   archive holds no tables.
     * @throws {TypeError} When the build, the input, a table name or a record is
     *   invalid.
     */
    async Import(input, options = {})
    {
        if (this.#readOnly)
        {
            throw new Error("Cannot import an SDE archive into a read-only database");
        }

        const metadata = NormalizeImportMetadata(options);
        const archive = ToReadable(input).pipe(unzipper.Parse({ forceStream: true }));
        const found = new Set();
        const tables = [];

        await Run(this.#database, "BEGIN IMMEDIATE");

        try
        {
            await Run(this.#database, "DELETE FROM sde_rows");
            await Run(this.#database, "DELETE FROM sde_tables");
            await Run(this.#database, "DELETE FROM sde_metadata");

            for await (const entry of archive)
            {
                const tableName = TableName(entry.path);

                if (!tableName)
                {
                    entry.autodrain();
                    continue;
                }

                if (found.has(tableName))
                {
                    entry.autodrain();
                    throw new Error(`SDE archive contains duplicate table ${tableName}`);
                }

                found.add(tableName);

                const rowCount = await this.#ImportTable(entry, tableName);

                tables.push(Object.freeze({ name: tableName, rowCount }));
            }

            if (!tables.length)
            {
                throw new Error("SDE archive does not contain JSONL tables");
            }

            for (const [ key, value ] of Object.entries(metadata))
            {
                await Run(
                    this.#database,
                    "INSERT INTO sde_metadata (key, value) VALUES (?, ?)",
                    [ key, JSON.stringify(value) ],
                );
            }

            await Run(this.#database, "COMMIT");
        }
        catch (error)
        {
            try
            {
                Run(this.#database, "ROLLBACK");
            }
            catch
            {
                // Preserve the original import failure.
            }

            throw error;
        }

        // After the commit, never inside it. A derived table is computed from
        // rows that are already durable, and it is written as a file beside the
        // database rather than into it — so it cannot be rolled back with an
        // import, and cannot be mistaken for something the source shipped.
        this.#Index();
        await this.#Derive();

        tables.sort((left, right) => left.name.localeCompare(right.name, "en"));

        return Object.freeze({
            ...metadata,
            tables: Object.freeze(tables),
        });
    }

    /**
     * Replaces the current contents from already-decoded tables.
     *
     * This is the same database `Import` writes, reached without a JSONL ZIP,
     * for a target with no acquirable archive, whose tables are assembled by
     * hand instead. Input is `{ tableName: { recordId: record } }` — the
     * shape `LoadTables` returns and `CjsToolSde` consumes — so a build is a
     * round trip rather than a second format.
     *
     * Record identities come from the caller's keys and are stored verbatim,
     * because an assembled record does not always carry its own key.
     *
     * @param {Object<string, (Object<string, Object<string, JsonValue>>|Map<string, Object<string, JsonValue>>)>} tables Records
     *   by record ID, by table name; an undefined table is skipped.
     * @param {object} [options={}] The metadata to store; the same keys `Import` takes.
     * @returns {Promise<object>} The frozen stored metadata, with `tables` listing
     *   each table's `name` and `rowCount` in name order.
     * @throws {Error} When the database is read-only or no table is supplied.
     * @throws {TypeError} When `tables` is not an object, or a table name, record
     *   ID, record or the build is invalid.
     */
    async ImportTables(tables, options = {})
    {
        if (this.#readOnly)
        {
            throw new Error("Cannot import tables into a read-only database");
        }

        if (!tables || typeof tables !== "object" || Array.isArray(tables))
        {
            throw new TypeError("SDE table import requires an object of tables");
        }

        const metadata = NormalizeImportMetadata(options);
        const entries = Object.entries(tables).filter(([ , records ]) => records !== undefined);

        if (!entries.length)
        {
            throw new Error("SDE table import requires at least one table");
        }

        const imported = [];

        await Run(this.#database, "BEGIN IMMEDIATE");

        try
        {
            await Run(this.#database, "DELETE FROM sde_rows");
            await Run(this.#database, "DELETE FROM sde_tables");
            await Run(this.#database, "DELETE FROM sde_metadata");

            for (const [ rawName, records ] of entries)
            {
                const name = NormalizeTableName(rawName);
                const rowCount = await this.#ImportRecords(name, records);

                imported.push(Object.freeze({ name, rowCount }));
            }

            for (const [ key, value ] of Object.entries(metadata))
            {
                await Run(
                    this.#database,
                    "INSERT INTO sde_metadata (key, value) VALUES (?, ?)",
                    [ key, JSON.stringify(value) ],
                );
            }

            await Run(this.#database, "COMMIT");
        }
        catch (error)
        {
            try
            {
                Run(this.#database, "ROLLBACK");
            }
            catch
            {
                // Preserve the original import failure.
            }

            throw error;
        }

        // After the commit, never inside it. A derived table is computed from
        // rows that are already durable, and it is written as a file beside the
        // database rather than into it — so it cannot be rolled back with an
        // import, and cannot be mistaken for something the source shipped.
        this.#Index();
        await this.#Derive();

        imported.sort((left, right) => left.name.localeCompare(right.name, "en"));

        return Object.freeze({
            ...metadata,
            tables: Object.freeze(imported),
        });
    }

    /**
     * Creates the map topic's locality indexes for whatever this database holds.
     *
     * After the commit and before the derivations, because a derivation reads
     * rows back and there is no reason to make it do so unindexed. Synchronous
     * and unguarded: this runs only on the import path, where the handle is
     * writable by construction and a failure to index is a failure to prepare.
     * The already-prepared case is `UpgradeQueryIndexes`, which has to be far
     * more careful.
     *
     * @returns {Array<string>} The names of the indexes created.
     */
    #Index()
    {
        return CreateQueryIndexes(this.#database);
    }

    /**
     * Whether this database carries every locality index its tables call for.
     *
     * @returns {boolean} True when no index the tables call for is missing.
     */
    HasQueryIndexes()
    {
        return HasQueryIndexes(this.#database);
    }

    /**
     * Adds the locality indexes to a database prepared before they existed.
     *
     * Separate from `open` and from `#Index`, and it takes a path rather than a
     * handle, because the serving handle is deliberately read-only: the map
     * topic must not be able to write to the database it reads. So this opens its
     * own writable handle, does the one write, and closes it.
     *
     * Best-effort by design. The file may be on a read-only mount, or another
     * process may hold it — and in every one of those cases the correct
     * behaviour is to serve slowly rather than to refuse to serve. The caller
     * gets the error to log; it does not get an exception to propagate.
     *
     * @param {string} filePath the prepared database file
     * @returns {{ created: Array<string>, error: Error|null }} the indexes created,
     *     and the error that stopped the upgrade, or null
     */
    static upgradeQueryIndexes(filePath)
    {
        let database = null;

        try
        {
            database = OpenDatabase(filePath, { readOnly: false });

            return { created: CreateQueryIndexes(database), error: null };
        }
        catch (error)
        {
            return { created: [], error };
        }
        finally
        {
            try
            {
                if (database) CloseDatabase(database);
            }
            catch
            {
                // Closing a handle we already failed to use adds nothing.
            }
        }
    }

    /**
     * Rebuilds the derived tables for whatever this database now holds.
     *
     * Both importers call it, which is the point: an SDE is an SDE whoever
     * produced it, so there is one derivation rather than one per source.
     * Runs every derivation whose inputs this database carries and keeps the
     * list on `derived`. A failed derivation is reported through
     * `onDerivationWarning` rather than thrown — see `CjsToolSdeDerivations`.
     *
     * @returns {Promise<Array<{name: string, version: number, file: string}>>} One
     *   frozen record per artifact written.
     */
    async #Derive()
    {
        const written = await RunDerivations(this, {
            onWarning: (message) => this.onDerivationWarning?.(message)
        });

        this.derived = written;

        return written;
    }

    /**
     * Returns exact source metadata and the complete table catalog.
     *
     * @returns {Promise<object>} The frozen metadata, with `tables` as
     *   `ListTables` gives it.
     */
    async Describe()
    {
        const metadata = await this.GetMetadata();
        const tables = await this.ListTables();

        return Object.freeze({ ...metadata, tables });
    }

    /**
     * Returns the exact-build metadata stored with the imported archive.
     *
     * @returns {Promise<object>} The frozen metadata: `schema`, `version`, `target`,
     *   `game`, `provider`, `build`, `releaseDate` and `source`.
     * @throws {Error} When a stored value is not valid JSON.
     */
    async GetMetadata()
    {
        const rows = await All(
            this.#database,
            "SELECT key, value FROM sde_metadata ORDER BY key",
        );
        const metadata = {};

        for (const row of rows)
        {
            metadata[row.key] = ParseStoredJson(row.value, `metadata ${row.key}`);
        }

        return Object.freeze(metadata);
    }

    /**
     * Lists every imported table and its exact row count.
     *
     * @returns {Promise<Array<{name: string, rowCount: number}>>} Frozen entries in
     *   name order.
     */
    async ListTables()
    {
        const rows = await All(
            this.#database,
            "SELECT name, row_count AS rowCount FROM sde_tables ORDER BY name",
        );

        return Object.freeze(rows.map(row => Object.freeze({
            name: row.name,
            rowCount: Number(row.rowCount),
        })));
    }

    /**
     * Returns whether an official table is present in this build.
     *
     * @param {string} name The table name.
     * @returns {Promise<boolean>} Whether the table was imported.
     * @throws {TypeError} When the name is not a valid table name.
     */
    async HasTable(name)
    {
        const tableName = NormalizeTableName(name);
        const row = await Get(
            this.#database,
            "SELECT 1 AS present FROM sde_tables WHERE name = ?",
            [ tableName ],
        );

        return Boolean(row);
    }

    /**
     * Returns a minimal wrapper over one official table.
     *
     * The table is not checked for presence; an absent one reads as empty.
     *
     * @param {string} name The table name.
     * @returns {CjsToolSdeTable} The wrapper.
     * @throws {TypeError} When the name is not a valid table name.
     */
    Table(name)
    {
        return new CjsToolSdeTable(this.#database, NormalizeTableName(name));
    }

    /**
     * Loads selected tables into the existing in-memory CjsToolSde input shape.
     *
     * English-only views discard other translations while each row is parsed.
     * Iteration avoids retaining a second full table of serialized payloads.
     * Stored rows and direct table queries preserve the original languages.
     *
     * @param {Array<string>} names Table names.
     * @param {object} [options] Bulk-view options.
     * @param {boolean} [options.englishOnly=false] Keep only English localized fields.
     * @returns {Promise<object>} `build`, plus each table as records keyed by
     *   record ID in record-key order.
     * @throws {TypeError} When no names are given or a name is invalid.
     */
    async LoadTables(names, { englishOnly = false } = {})
    {
        if (!Array.isArray(names) || !names.length)
        {
            throw new TypeError("SDE table load requires at least one table name");
        }

        const metadata = await this.GetMetadata();
        const output = { build: metadata.build };

        for (const name of names.map(NormalizeTableName))
        {
            const statement = this.#database.prepare(
                "SELECT record_id AS id, payload FROM sde_rows "
                    + `WHERE table_name = ? ORDER BY ${RECORD_ORDER}`,
            );
            const records = {};

            for (const row of statement.iterate(name))
            {
                Object.defineProperty(records, row.id, {
                    value: ParseStoredJson(row.payload, `${name} ${row.id}`, englishOnly ? EnglishField : undefined),
                    enumerable: true,
                    configurable: true,
                    writable: true,
                });
            }

            output[name] = records;
        }

        return output;
    }

    /**
     * Closes the SQLite handle.
     *
     * Closing twice is harmless: the second call does nothing.
     *
     * @returns {Promise<void>}
     */
    async Close()
    {
        if (!this.#database)
        {
            return;
        }

        const database = this.#database;

        this.#database = null;
        await CloseDatabase(database);
    }

    /**
     * Writes the tools-core schema into the database `create` opened.
     *
     * Turns foreign keys on, stamps `user_version` with `DATABASE_VERSION`, and
     * creates the `sde_metadata`, `sde_tables` and `sde_rows` tables and the
     * `sde_rows_search_name` index, each only where it is missing.
     *
     * @returns {Promise<void>} Settles when the schema is in place.
     */
    async #Initialize()
    {
        await Run(this.#database, "PRAGMA foreign_keys = ON");
        await Run(this.#database, `PRAGMA user_version = ${DATABASE_VERSION}`);
        await Run(this.#database, `
            CREATE TABLE IF NOT EXISTS sde_metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
        `);
        await Run(this.#database, `
            CREATE TABLE IF NOT EXISTS sde_tables (
                name TEXT PRIMARY KEY,
                row_count INTEGER NOT NULL
            )
        `);
        await Run(this.#database, `
            CREATE TABLE IF NOT EXISTS sde_rows (
                table_name TEXT NOT NULL,
                record_id TEXT NOT NULL,
                search_name TEXT,
                payload TEXT NOT NULL,
                PRIMARY KEY (table_name, record_id),
                FOREIGN KEY (table_name) REFERENCES sde_tables(name) ON DELETE CASCADE
            )
        `);
        await Run(this.#database, `
            CREATE INDEX IF NOT EXISTS sde_rows_search_name
            ON sde_rows (table_name, search_name)
        `);
    }

    /**
     * Checks that an existing database is one this package writes, before
     * `open` or `refresh` hands it out.
     *
     * Its `user_version` must be `DATABASE_VERSION`, and the `schema` in its
     * metadata must be `DATABASE_SCHEMA`.
     *
     * @returns {Promise<void>} Settles when both match.
     * @throws {Error} When the `user_version` is not `DATABASE_VERSION`.
     * @throws {Error} When the stored schema is not `DATABASE_SCHEMA`.
     */
    async #Verify()
    {
        const version = await Get(this.#database, "PRAGMA user_version");

        if (Number(version?.user_version) !== DATABASE_VERSION)
        {
            throw new Error(
                `Unsupported SDE database version ${version?.user_version ?? "unknown"}`,
            );
        }

        const metadata = await this.GetMetadata();

        if (metadata.schema !== DATABASE_SCHEMA)
        {
            throw new Error(`Unsupported SDE database schema ${metadata.schema ?? "unknown"}`);
        }
    }

    /**
     * Imports one JSON Lines archive entry as one table.
     *
     * Registers the table, inserts one row per JSON Lines record keyed by its
     * `_key`, `_recordId`, `id` or line number, and stores the row count.
     *
     * @param {UnzipperEntry} entry One archive entry.
     * @param {string} tableName The table the entry holds.
     * @returns {Promise<number>} The rows inserted.
     * @throws {TypeError} When a record is not an object.
     */
    async #ImportTable(entry, tableName)
    {
        await Run(
            this.#database,
            "INSERT INTO sde_tables (name, row_count) VALUES (?, 0)",
            [ tableName ],
        );

        const statement = await Prepare(this.#database, `
            INSERT INTO sde_rows (table_name, record_id, search_name, payload)
            VALUES (?, ?, ?, ?)
        `);
        let rowCount = 0;

        try
        {
            for await (const [ record, lineNumber ] of CjsJsonlFormat.iterate(entry, { source: tableName }))
            {
                if (!record || typeof record !== "object" || Array.isArray(record))
                {
                    throw new TypeError(`Invalid JSON Lines record in ${tableName} at line ${lineNumber}: record must be an object`);
                }

                const recordID = RecordId(record, lineNumber);

                StatementRun(statement, [
                    tableName,
                    recordID,
                    SearchName(record),
                    JSON.stringify(record),
                ]);
                rowCount += 1;
            }
        }
        finally
        {
            await Finalize(statement);
        }

        await Run(
            this.#database,
            "UPDATE sde_tables SET row_count = ? WHERE name = ?",
            [ rowCount, tableName ],
        );

        return rowCount;
    }

    /**
     * Imports one table of decoded records.
     *
     * Registers the table, inserts one row per record under the caller's key,
     * and stores the row count.
     *
     * @param {string} tableName The table name.
     * @param {Object<string, Object<string, JsonValue>>|Map<string, Object<string, JsonValue>>|null|undefined} records
     *   Records by record ID.
     * @returns {Promise<number>} The rows inserted.
     * @throws {TypeError} When a record is not an object or a key is empty.
     */
    async #ImportRecords(tableName, records)
    {
        const rows = records instanceof Map
            ? [ ...records.entries() ]
            : Object.entries(records ?? {});

        await Run(
            this.#database,
            "INSERT INTO sde_tables (name, row_count) VALUES (?, 0)",
            [ tableName ],
        );

        const statement = await Prepare(this.#database, `
            INSERT INTO sde_rows (table_name, record_id, search_name, payload)
            VALUES (?, ?, ?, ?)
        `);
        let rowCount = 0;

        try
        {
            for (const [ key, record ] of rows)
            {
                if (!record || typeof record !== "object" || Array.isArray(record))
                {
                    throw new TypeError(
                        `SDE record ${key} in ${tableName} must be an object`,
                    );
                }

                StatementRun(statement, [
                    tableName,
                    NormalizeRecordId(key),
                    SearchName(record),
                    JSON.stringify(record),
                ]);
                rowCount += 1;
            }
        }
        finally
        {
            await Finalize(statement);
        }

        await Run(
            this.#database,
            "UPDATE sde_tables SET row_count = ? WHERE name = ?",
            [ rowCount, tableName ],
        );

        return rowCount;
    }

}

/** Minimal paginated interface over one official EVE SDE table. */
export class CjsToolSdeTable
{

    #database = null;

    /**
     * Creates a SDE repository sde table from caller-supplied configuration.
     *
     * @param {BetterSqlite3Database} database An open better-sqlite3 handle.
     * @param {string} name The validated table name.
     */
    constructor(database, name)
    {
        this.#database = database;
        this.name = name;
        Object.freeze(this);
    }

    /**
     * Returns the table row count, or null when the table is absent.
     *
     * @returns {Promise<number|null>} The row count.
     */
    async Count()
    {
        const row = await Get(
            this.#database,
            "SELECT row_count AS rowCount FROM sde_tables WHERE name = ?",
            [ this.name ],
        );

        return row ? Number(row.rowCount) : null;
    }

    /**
     * Returns one record by its official key, or null when absent.
     *
     * @param {number|string} id The record key.
     * @returns {Promise<CjsToolSdeTableRecord|null>} The
     *   frozen record.
     * @throws {TypeError} When the key is empty.
     */
    async Get(id)
    {
        const recordID = NormalizeRecordId(id);
        const row = await Get(
            this.#database,
            "SELECT record_id AS id, payload FROM sde_rows "
                + "WHERE table_name = ? AND record_id = ?",
            [ this.name, recordID ],
        );

        return row ? SerializeRow(this.name, row) : null;
    }

    /**
     * Lists one deterministic page in official record-key order.
     *
     * Numeric keys come first in numeric order, then the rest.
     *
     * @param {object} [options={}] The page.
     * @param {number|string} [options.limit=100] Records per page, 1 to 1000.
     * @param {number|string} [options.offset=0] Records to skip.
     * @returns {Promise<Array<CjsToolSdeTableRecord>>} The
     *   frozen page.
     * @throws {TypeError} When the limit or offset is out of range.
     */
    async List(options = {})
    {
        const { limit, offset } = NormalizePage(options);
        const rows = await All(
            this.#database,
            "SELECT record_id AS id, payload FROM sde_rows "
                + `WHERE table_name = ? ORDER BY ${RECORD_ORDER} LIMIT ? OFFSET ?`,
            [ this.name, limit, offset ],
        );

        return Object.freeze(rows.map(row => SerializeRow(this.name, row)));
    }

    /**
     * Searches common name fields and raw JSON without table-specific schema.
     *
     * A case-insensitive substring match against the record's name and its
     * whole JSON text.
     *
     * @param {string} query The text to find.
     * @param {object} [options={}] The page.
     * @param {number|string} [options.limit=100] Records per page, 1 to 1000.
     * @param {number|string} [options.offset=0] Records to skip.
     * @returns {Promise<Array<CjsToolSdeTableRecord>>} The
     *   frozen page, in record-key order.
     * @throws {TypeError} When the query is empty or the page is out of range.
     */
    async Search(query, options = {})
    {
        const text = String(query ?? "").trim().toLocaleLowerCase("en-US");

        if (!text)
        {
            throw new TypeError("SDE table search query must be non-empty");
        }

        const { limit, offset } = NormalizePage(options);
        const pattern = `%${EscapeLike(text)}%`;
        const rows = await All(
            this.#database,
            "SELECT record_id AS id, payload FROM sde_rows "
                + "WHERE table_name = ? AND (search_name LIKE ? ESCAPE '\\' "
                + "OR lower(payload) LIKE ? ESCAPE '\\') "
                + `ORDER BY ${RECORD_ORDER} LIMIT ? OFFSET ?`,
            [ this.name, pattern, pattern, limit, offset ],
        );

        return Object.freeze(rows.map(row => SerializeRow(this.name, row)));
    }

    /**
     * Filters a scalar field or JSON array without requiring a table schema.
     *
     * Values compare as text, and `true` and `false` match the stored 1 and 0.
     *
     * @param {string} field The field, as a dotted path of identifiers.
     * @param {string|number|boolean} value The value to match.
     * @param {object} [options={}] The page and the match mode.
     * @param {number|string} [options.limit=100] Records per page, 1 to 1000.
     * @param {number|string} [options.offset=0] Records to skip.
     * @param {boolean} [options.contains=false] Match an element of a JSON array
     *   field instead of the field itself.
     * @returns {Promise<Array<CjsToolSdeTableRecord>>} The
     *   frozen page, in record-key order.
     * @throws {TypeError} When the path or value is invalid or the page is out of range.
     */
    async Find(field, value, options = {})
    {
        const jsonPath = NormalizeJsonPath(field);
        const expected = NormalizeFilterValue(value);
        const { limit, offset } = NormalizePage(options);
        const contains = options.contains === true;

        // The scalar path writes the JSON path into the SQL as a literal while
        // the value stays bound. That is not a shortcut, it is the whole reason
        // the locality indexes in `CjsToolSdeQueryIndexes` do anything: SQLite
        // matches an index on an expression *syntactically*, and a bound
        // parameter is not the literal the index was built on. With the path
        // bound, every one of those indexes is created, occupies disk, and is
        // never once used — the planner silently falls back to a full scan of
        // the table's JSON, which is exactly the 640ms it was meant to remove.
        //
        // Safe because `NormalizeJsonPath` admits only /^[A-Za-z_][A-Za-z0-9_]*$/
        // segments and throws on anything else, so the interpolated text cannot
        // carry a quote. The value, which is caller data, is still a parameter.
        const predicate = contains
            ? "EXISTS (SELECT 1 FROM json_each(sde_rows.payload, ?) AS item "
                + "WHERE CAST(item.value AS TEXT) = ?)"
            : `CAST(json_extract(payload, '${jsonPath}') AS TEXT) = ?`;
        const rows = await All(
            this.#database,
            "SELECT record_id AS id, payload FROM sde_rows "
                + `WHERE table_name = ? AND ${predicate} `
                + `ORDER BY ${RECORD_ORDER} LIMIT ? OFFSET ?`,
            contains
                ? [ this.name, jsonPath, expected, limit, offset ]
                : [ this.name, expected, limit, offset ],
        );

        return Object.freeze(rows.map(row => SerializeRow(this.name, row)));
    }

}

function NormalizeImportMetadata(options)
{
    const build = utils.normalizeExactBuildNumber(options.build, {
        message: `Invalid exact SDE build "${options.build}"`,
    });

    // These defaults describe the official EVE archive. Target is the cache
    // and routing identity; game and provider are retained only as provenance
    // metadata so an exported database can accurately describe its source.
    return Object.freeze({
        schema: DATABASE_SCHEMA,
        version: DATABASE_VERSION,
        target: NormalizeOptionalText(options.target) ?? "eve",
        game: NormalizeOptionalText(options.game) ?? "Eve",
        provider: NormalizeOptionalText(options.provider) ?? "ccp",
        build,
        releaseDate: NormalizeOptionalText(options.releaseDate),
        source: NormalizeSource(options.source),
    });
}

function NormalizeSource(value)
{
    if (value && typeof value === "object" && !Array.isArray(value))
    {
        return Object.freeze({ ...value });
    }

    const url = NormalizeOptionalText(value);

    return Object.freeze({
        format: "ccp-jsonl-zip",
        ...(url ? { url } : {}),
    });
}

function NormalizeOptionalText(value)
{
    const text = String(value ?? "").trim();

    return text || null;
}

function TableName(value)
{
    const normalized = String(value ?? "").replaceAll("\\", "/");
    const fileName = normalized.split("/").pop();

    return fileName?.endsWith(".jsonl")
        ? NormalizeTableName(fileName.slice(0, -".jsonl".length))
        : null;
}

function NormalizeTableName(value)
{
    const name = String(value ?? "").trim();

    if (!TableNamePattern.test(name))
    {
        throw new TypeError(`Invalid SDE table name "${value}"`);
    }

    return name;
}

function NormalizeRecordId(value)
{
    const id = String(value ?? "").trim();

    if (!id)
    {
        throw new TypeError("SDE record ID must be non-empty");
    }

    return id;
}

function NormalizeJsonPath(value)
{
    const fields = String(value ?? "").trim().split(".");

    if (!fields.length || fields.some(field => !FieldNamePattern.test(field)))
    {
        throw new TypeError(`Invalid SDE field path "${value}"`);
    }

    return `$${fields.map(field => `."${field}"`).join("")}`;
}

function NormalizeFilterValue(value)
{
    if (value === true || String(value).toLowerCase() === "true")
    {
        return "1";
    }

    if (value === false || String(value).toLowerCase() === "false")
    {
        return "0";
    }

    const normalized = String(value ?? "").trim();

    if (!normalized)
    {
        throw new TypeError("SDE field filter value must be non-empty");
    }

    return normalized;
}

function RecordId(record, lineNumber)
{
    return NormalizeRecordId(
        record._key
        ?? record._recordId
        ?? record.id
        ?? lineNumber,
    );
}

function SearchName(record)
{
    const value = record.name
        ?? record.typeName
        ?? record.internalName
        ?? record.displayName
        ?? null;

    if (value && typeof value === "object" && !Array.isArray(value))
    {
        return NormalizeOptionalText(
            value.en
            ?? value.enUS
            ?? value.en_us
            ?? Object.values(value)[0],
        )?.toLocaleLowerCase("en-US") ?? null;
    }

    return NormalizeOptionalText(value)?.toLocaleLowerCase("en-US") ?? null;
}

function NormalizePage(options)
{
    const limit = Number(options.limit ?? DEFAULT_PAGE_SIZE);
    const offset = Number(options.offset ?? 0);

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE)
    {
        throw new TypeError(`SDE page limit must be between 1 and ${MAX_PAGE_SIZE}`);
    }

    if (!Number.isSafeInteger(offset) || offset < 0)
    {
        throw new TypeError("SDE page offset must be a non-negative integer");
    }

    return { limit, offset };
}

function EscapeLike(value)
{
    return value.replace(/[\\%_]/gu, match => `\\${match}`);
}

function SerializeRow(table, row)
{
    return Object.freeze({
        table,
        id: String(row.id),
        payload: ParseStoredJson(row.payload, `${table} ${row.id}`),
    });
}

/** Narrows localized SDE fields for English-only bulk consumers without a language fallback. */
function EnglishField(key, value)
{
    if (!LOCALIZED_FIELDS.has(key) || value === null || typeof value !== "object" || Array.isArray(value))
    {
        return value;
    }

    return Object.hasOwn(value, "en") ? { en: value.en } : {};
}

function ParseStoredJson(value, label, reviver = undefined)
{
    try
    {
        return JSON.parse(value, reviver);
    }
    catch (error)
    {
        throw new Error(`Invalid stored JSON for ${label}: ${error.message}`);
    }
}

function ToReadable(value)
{
    if (value instanceof Uint8Array || value instanceof ArrayBuffer)
    {
        return Readable.from([ Buffer.from(value) ]);
    }

    if (value && typeof value.pipe === "function")
    {
        return value;
    }

    if (value && typeof value.getReader === "function")
    {
        return Readable.fromWeb(value);
    }

    throw new TypeError("SDE archive input must be ZIP bytes or a readable body");
}

function OpenDatabase(filePath, options = {})
{
    return new Database(filePath, {
        readonly: options.readOnly === true,
        fileMustExist: options.readOnly === true,
    });
}

function CloseDatabase(database)
{
    database.close();
}

function Run(database, sql, parameters = [])
{
    return database.prepare(sql).run(...parameters);
}

function Get(database, sql, parameters = [])
{
    return database.prepare(sql).get(...parameters) ?? null;
}

function All(database, sql, parameters = [])
{
    return database.prepare(sql).all(...parameters);
}

function Prepare(database, sql)
{
    return database.prepare(sql);
}

function StatementRun(statement, parameters)
{
    return statement.run(...parameters);
}

function Finalize(_statement)
{
    // better-sqlite3 statements are finalized with their owning connection.
}

export {
    DATABASE_SCHEMA as CJS_SDE_DATABASE_SCHEMA,
    DATABASE_VERSION as CJS_SDE_DATABASE_VERSION,
};
