import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import unzipper from "unzipper";
import { CjsJsonlFormat } from "@carbonenginejs/runtime/resource/formats/jsonl";

import { CjsToolSdeDatabase } from "./CjsToolSdeDatabase.js";
import * as utils from "../utils.js";
import { fetchWithUserAgent } from "../internal/CjsToolUserAgent.js";

const DEFAULT_LATEST_URL =
    "https://developers.eveonline.com/static-data/tranquility/latest.jsonl";

const DEFAULT_ARCHIVE_URL_TEMPLATE =
    "https://developers.eveonline.com/static-data/tranquility/"
    + "eve-online-static-data-{build}-jsonl.zip";

const PREPARED_TABLES = Object.freeze([
    "types",
    "graphics",
    "skins",
    "skinMaterials",
    "skinLicenses",
    "materialSets",
    "graphicMaterialSets",
    "groups"
]);

// `groups` is optional for the same reason `materialSets` is: it is wanted by
// one consumer — the DNA index, to tell a ship from an NPC entity sharing its
// hull — and a source without it should still prepare rather than fail.
const OPTIONAL_TABLES = Object.freeze([ "materialSets", "groups" ]);

const REQUIRED_TABLES = Object.freeze(PREPARED_TABLES.filter(name => !OPTIONAL_TABLES.includes(name)));

/** Acquires exact-build JSONL archives and prepares CjsToolSde input tables. */
export class CjsToolSdeArchive
{

    #fetch = null;

    #latestUrl = "";

    #archiveUrlTemplate = "";

    #timeoutMs = 0;

    #latest = null;

    /** Whether each build asked for is published, until the next check is due. */
    #published = new Map();

    #now = null;

    /**
     * Creates an archive reader with injectable network access for offline tests.
     *
     * @param {object} [options={}] Reader configuration.
     * @param {function(string, RequestInit): Promise<Response>} [options.fetch] Network
     *   fetch; `fetchWithUserAgent` when absent.
     * @param {string} [options.latestUrl] The latest-build feed; the Tranquility
     *   channel when absent.
     * @param {string} [options.archiveUrlTemplate] Archive URL with a `{build}`
     *   placeholder; the Tranquility archive when absent.
     * @param {number} [options.timeoutMs=300000] Timeout for each request.
     * @param {function(): number} [options.now=Date.now] Clock, in epoch milliseconds.
     * @throws {TypeError} When `fetch` or `now` is not a function, the timeout is
     *   not a positive integer, or the template lacks `{build}`.
     */
    constructor(options = {})
    {
        this.#fetch = options.fetch ?? fetchWithUserAgent;
        this.#latestUrl = String(options.latestUrl ?? DEFAULT_LATEST_URL);
        this.#archiveUrlTemplate = String(
            options.archiveUrlTemplate ?? DEFAULT_ARCHIVE_URL_TEMPLATE
        );
        this.#timeoutMs = NormalizeTimeout(options.timeoutMs ?? 5 * 60 * 1000);
        this.#latest = null;
        this.#now = options.now ?? Date.now;

        if (typeof this.#fetch !== "function")
        {
            throw new TypeError("CjsToolSdeArchive requires a fetch implementation");
        }

        if (typeof this.#now !== "function")
        {
            throw new TypeError("CjsToolSdeArchive now must be a function");
        }

        if (!this.#archiveUrlTemplate.includes("{build}"))
        {
            throw new TypeError("SDE archive URL template must contain {build}");
        }
    }

    /**
     * Resolves the archive's latest metadata to one exact numeric SDE build.
     *
     * The answer is held until the next check is due, and a failed read is not
     * held.
     *
     * @returns {Promise<{build: number, releaseDate: string|null, source: string}>} The
     *   latest build, its release date, and the feed it was read from.
     * @throws {TypeError} When the clock returns an invalid time or the feed's
     *   build is not an exact build number.
     * @throws {Error} When the feed cannot be fetched.
     */
    async ResolveLatest()
    {
        const now = Number(this.#now());

        if (!Number.isFinite(now))
        {
            throw new TypeError("CjsToolSdeArchive now returned an invalid time");
        }

        if (this.#latest && this.#latest.expiresAt > now)
        {
            return this.#latest.value;
        }

        const value = this.#ResolveLatest();
        const entry = Object.freeze({
            expiresAt: now + utils.getEveLatestBuildCacheTTL(now),
            value,
        });

        this.#latest = entry;

        try
        {
            return await value;
        }
        catch (error)
        {
            if (this.#latest === entry) this.#latest = null;
            throw error;
        }
    }

    /**
     * Whether the channel publishes a build, asked without downloading it and kept until the next check is due, as the
     * latest build is.
     *
     * @param {string} build The exact build.
     * @returns {Promise<boolean>} Whether its archive is there.
     */
    async HasBuild(build)
    {
        const now = Number(this.#now());
        const known = this.#published.get(build);
        if (known !== undefined && known.expiresAt > now) return known.value;

        const response = await this.#fetch(this.#archiveUrlTemplate.replace("{build}", build), {
            method: "HEAD",
            signal: AbortSignal.timeout(this.#timeoutMs)
        });

        this.#published.set(build, { expiresAt: now + utils.getEveLatestBuildCacheTTL(now), value: response.ok });
        return response.ok;
    }

    /**
     * Reads the latest-build feed and resolves its selected exact SDE archive
     * record.
     *
     * @returns {Promise<{build: number, releaseDate: string|null, source: string}>} The
     *   `sde` record's build, or the first record's when none is keyed `sde`.
     */
    async #ResolveLatest()
    {
        const response = await this.#Fetch(this.#latestUrl);
        const text = await response.text();
        const records = CjsJsonlFormat.read(text, { source: this.#latestUrl });
        const selected = records.find(record => record?._key === "sde") ?? records[0];
        const build = utils.normalizeExactBuildNumber(selected?.buildNumber, {
            message: `Invalid exact SDE build "${selected?.buildNumber}"`,
        });

        return Object.freeze({
            build,
            releaseDate: NormalizeOptionalText(selected?.releaseDate),
            source: this.#latestUrl
        });
    }

    /**
     * Downloads and prepares the acquired archive for one exact numeric build.
     *
     * @param {object} [options={}] What to prepare.
     * @param {number|string} options.build The exact build.
     * @param {string} [options.archiveUrl] The archive to read; the template's URL
     *   for the build when absent.
     * @param {string} [options.releaseDate] The release date to record.
     * @returns {Promise<object>} The prepared tables; see `Read`.
     * @throws {TypeError} When the build is not an exact build number.
     * @throws {Error} When the archive cannot be fetched or read.
     */
    async Prepare(options = {})
    {
        const build = utils.normalizeExactBuildNumber(options.build, {
            message: `Invalid exact SDE build "${options.build}"`,
        });
        const source = String(
            options.archiveUrl
            ?? this.#archiveUrlTemplate.replace("{build}", String(build))
        );
        const response = await this.#Fetch(source);

        return this.Read(response.body, {
            build,
            releaseDate: options.releaseDate,
            source
        });
    }

    /**
     * Downloads every acquired table into one exact-build SQLite database.
     *
     * @param {object} [options={}] What to prepare; passed on to `WriteDatabase`.
     * @param {number|string} options.build The exact build.
     * @param {string} options.databasePath Where the database is written.
     * @param {string} [options.archiveUrl] The archive to read; the template's URL
     *   for the build when absent.
     * @param {string} [options.releaseDate] The release date to record.
     * @returns {Promise<CjsToolSdeDatabase>} The database, open and writable.
     * @throws {TypeError} When the build is not an exact build number or the path
     *   is missing.
     * @throws {Error} When the archive cannot be fetched or imported.
     */
    async PrepareDatabase(options = {})
    {
        const build = utils.normalizeExactBuildNumber(options.build, {
            message: `Invalid exact SDE build "${options.build}"`,
        });
        const source = String(
            options.archiveUrl
            ?? this.#archiveUrlTemplate.replace("{build}", String(build))
        );
        const response = await this.#Fetch(source);

        return this.WriteDatabase(response.body, {
            ...options,
            build,
            source,
        });
    }

    /**
     * Writes a caller-supplied official JSONL ZIP into an exact-build database.
     *
     * A new database is built beside the target and moved into place, so a
     * failed import never leaves a half-written file. An existing database that
     * cannot be opened is replaced the same way; one that opens is imported in
     * place.
     *
     * @param {Uint8Array|ArrayBuffer|Readable|ReadableStream} input The ZIP bytes
     *   or a readable body.
     * @param {object} [options={}] Write options.
     * @param {string} options.databasePath Where the database is written.
     * @param {number|string} options.build The exact build.
     * @param {string} [options.releaseDate] The release date to record.
     * @param {string|object} [options.source] The source URL or description to record.
     * @returns {Promise<CjsToolSdeDatabase>} The database, open and writable.
     * @throws {TypeError} When the path is missing, the build is not an exact
     *   build number, or the input is not ZIP bytes or a readable body.
     * @throws {Error} When the archive cannot be imported.
     */
    async WriteDatabase(input, options = {})
    {
        if (!options.databasePath)
        {
            throw new TypeError("SDE database preparation requires databasePath");
        }

        const databasePath = path.resolve(String(options.databasePath));
        const importOptions = {
            build: utils.normalizeExactBuildNumber(options.build, {
                message: `Invalid exact SDE build "${options.build}"`,
            }),
            releaseDate: options.releaseDate,
            source: options.source,
        };

        if (!await FileExists(databasePath))
        {
            return WriteNewDatabase(input, databasePath, importOptions, false);
        }

        let database;

        try
        {
            database = await CjsToolSdeDatabase.open(databasePath, { readOnly: false });
        }
        catch
        {
            return WriteNewDatabase(input, databasePath, importOptions, true);
        }

        try
        {
            await database.Import(input, importOptions);

            return database;
        }
        catch (error)
        {
            await database.Close();
            throw error;
        }
    }

    /**
     * Prepares CjsToolSde input from caller-supplied ZIP bytes or a readable body.
     *
     * Only the tables `CjsToolSde` reads are kept; every other entry is drained.
     *
     * @param {Uint8Array|ArrayBuffer|Readable|ReadableStream} input The ZIP bytes
     *   or a readable body.
     * @param {object} [options={}] Read options.
     * @param {number|string} options.build The exact build.
     * @param {string} [options.source] The source URL to record.
     * @param {string} [options.releaseDate] The release date to record.
     * @returns {Promise<object>} Frozen `schema`, `version`, `build`, `source` and
     *   `releaseDate`, plus each prepared table as records keyed by ID.
     * @throws {TypeError} When the build is not an exact build number or the input
     *   is not ZIP bytes or a readable body.
     * @throws {Error} When a table repeats, a record repeats or has no key, or a
     *   required table is missing.
     */
    async Read(input, options = {})
    {
        const build = utils.normalizeExactBuildNumber(options.build, {
            message: `Invalid exact SDE build "${options.build}"`,
        });
        const source = NormalizeOptionalText(options.source);
        const tables = Object.fromEntries(PREPARED_TABLES.map(name => [ name, {} ]));
        const found = new Set();
        const archive = ToReadable(input).pipe(unzipper.Parse({ forceStream: true }));

        for await (const entry of archive)
        {
            const tableName = TableName(entry.path);

            if (!tableName || !PREPARED_TABLES.includes(tableName))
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
            tables[tableName] = await ReadTable(entry, tableName);
        }

        const missing = REQUIRED_TABLES.filter(name => !found.has(name));

        if (missing.length)
        {
            throw new Error(`SDE archive is missing required tables: ${missing.join(", ")}`);
        }

        return Object.freeze({
            schema: "carbon.sde.prepared",
            version: 1,
            build,
            source: source
                ? Object.freeze({ format: "ccp-jsonl-zip", url: source })
                : Object.freeze({ format: "ccp-jsonl-zip" }),
            releaseDate: NormalizeOptionalText(options.releaseDate),
            ...tables
        });
    }

    /**
     * Fetches one archive endpoint with a bounded timeout and validates the HTTP
     * response.
     *
     * @param {string} url The endpoint.
     * @returns {Promise<Response>} The successful response.
     * @throws {Error} When the response is not OK.
     */
    async #Fetch(url)
    {
        const controller = new AbortController();
        const timer = globalThis.setTimeout(() => controller.abort(), this.#timeoutMs);

        try
        {
            const response = await this.#fetch(url, { signal: controller.signal });

            if (!response?.ok)
            {
                throw new Error(
                    `SDE fetch failed for ${url} with status ${response?.status ?? "unknown"}`
                );
            }

            return response;
        }
        finally
        {
            globalThis.clearTimeout(timer);
        }
    }

}

async function WriteNewDatabase(input, databasePath, importOptions, replaceInvalid)
{
    const temporaryPath = `${databasePath}.${randomUUID()}.tmp`;
    const database = await CjsToolSdeDatabase.create(temporaryPath);

    try
    {
        await database.Import(input, importOptions);
        await database.Close();
        await InstallDatabase(temporaryPath, databasePath, replaceInvalid);

        return CjsToolSdeDatabase.open(databasePath, { readOnly: false });
    }
    catch (error)
    {
        await database.Close();
        throw error;
    }
    finally
    {
        await RemoveDatabaseFiles(temporaryPath);
    }
}

async function InstallDatabase(temporaryPath, databasePath, replaceInvalid)
{
    if (!replaceInvalid)
    {
        await fs.link(temporaryPath, databasePath);
        return;
    }

    const backupPath = `${databasePath}.${randomUUID()}.invalid`;
    let replaced = false;

    await fs.rename(databasePath, backupPath);

    try
    {
        await fs.rename(temporaryPath, databasePath);
        replaced = true;
    }
    catch (error)
    {
        await fs.rename(backupPath, databasePath);
        throw error;
    }
    finally
    {
        if (replaced)
        {
            await RemoveDatabaseFiles(backupPath);
        }
    }
}

async function RemoveDatabaseFiles(databasePath)
{
    await Promise.all([
        databasePath,
        `${databasePath}-journal`,
        `${databasePath}-shm`,
        `${databasePath}-wal`,
    ].map(filePath => fs.rm(filePath, { force: true })));
}

async function FileExists(filePath)
{
    try
    {
        await fs.access(filePath);
        return true;
    }
    catch (error)
    {
        if (error?.code === "ENOENT")
        {
            return false;
        }

        throw error;
    }
}

async function ReadTable(entry, tableName)
{
    const rows = {};
    for await (const [record] of CjsJsonlFormat.iterate(entry, { source: tableName }))
    {
        const id = RecordId(record, tableName);

        if (Object.hasOwn(rows, id))
        {
            throw new Error(`Duplicate ${tableName} record ID ${id}`);
        }

        rows[id] = record;
    }

    return SortRecords(rows);
}

function SortRecords(records)
{
    return Object.fromEntries(Object.entries(records).sort(([ left ], [ right ]) =>
        left.localeCompare(right, "en", { numeric: true })
    ));
}

function RecordId(record, tableName)
{
    if (!record || typeof record !== "object" || Array.isArray(record))
    {
        throw new TypeError(`${tableName} JSON Lines entries must be objects`);
    }

    const value = record._key ?? record._recordId ?? record.id;
    const id = String(value ?? "").trim();

    if (!id)
    {
        throw new Error(`${tableName} record does not define _key`);
    }

    return id;
}

function TableName(value)
{
    const normalized = String(value ?? "").replaceAll("\\", "/");
    const fileName = normalized.split("/").pop();

    return fileName?.endsWith(".jsonl")
        ? fileName.slice(0, -".jsonl".length)
        : null;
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

function NormalizeTimeout(value)
{
    const timeout = Number(value);

    if (!Number.isSafeInteger(timeout) || timeout <= 0)
    {
        throw new TypeError(`Invalid SDE timeout "${value}"`);
    }

    return timeout;
}

function NormalizeOptionalText(value)
{
    const text = String(value ?? "").trim();

    return text || null;
}

export { PREPARED_TABLES as CJS_SDE_PREPARED_TABLES };
