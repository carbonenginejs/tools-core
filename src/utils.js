import { NextCheckDelay } from "./build/CjsToolBuildSchedule.js";

/**
 * A value JSON can represent: null, a boolean, a number, a string, or an array
 * or object of such values.
 *
 * @typedef {null|boolean|number|string|JsonValue[]|Object<string, JsonValue>} JsonValue
 */

/**
 * Reports whether a value is represented solely by decimal build digits once
 * converted to a string and trimmed.
 *
 * @param {?(string|number)} value Build reference; null and undefined are not exact.
 * @returns {boolean} True when the value is an exact numeric build.
 */
export function isExactBuild(value)
{
    return /^\d+$/u.test(String(value ?? "").trim());
}

/**
 * Validates an exact build reference and returns its canonical decimal string.
 *
 * @param {?(string|number)} value Build reference.
 * @param {object} [options={}] Validation options.
 * @param {string} [options.message] Error message to throw in place of the default one.
 * @returns {string} The trimmed decimal build string.
 * @throws {TypeError} When the value is not an exact numeric build.
 */
export function normalizeExactBuild(value, options = {})
{
    const build = String(value ?? "").trim();

    if (!isExactBuild(build))
    {
        throw new TypeError(options.message ?? `Invalid exact build "${value}"`);
    }

    return build;
}

/**
 * Validates an exact build reference and returns it as a non-negative safe
 * integer.
 *
 * @param {string|number} value Build reference, converted with `Number`.
 * @param {object} [options={}] Validation options.
 * @param {string} [options.message] Error message to throw in place of the default one.
 * @returns {number} The build number.
 * @throws {TypeError} When the value is not a non-negative safe integer.
 */
export function normalizeExactBuildNumber(value, options = {})
{
    const build = Number(value);

    if (!Number.isSafeInteger(build) || build < 0)
    {
        throw new TypeError(options.message ?? `Invalid exact build "${value}"`);
    }

    return build;
}

/**
 * Requires a non-null, non-array object and returns it unchanged.
 *
 * @param {unknown} value Value to check.
 * @param {string} label Name of the value, used in the error message.
 * @returns {object} The value.
 * @throws {TypeError} When the value is not a non-null, non-array object.
 */
export function requireObject(value, label)
{
    if (!value || typeof value !== "object" || Array.isArray(value))
    {
        throw new TypeError(`${label} must be an object`);
    }

    return value;
}

/**
 * Normalizes absent and empty values to null while stringifying supplied values.
 *
 * @param {unknown} value Value to normalize.
 * @returns {?string} Null for undefined, null or the empty string; otherwise the value as a string.
 */
export function optionalString(value)
{
    return value === undefined || value === null || value === "" ? null : String(value);
}

/**
 * Joins a base URL and relative path with exactly one separating slash.
 *
 * @param {string} baseUrl Base URL; trailing slashes are dropped.
 * @param {string} relativePath Relative path; leading slashes are dropped.
 * @returns {string} The joined URL.
 */
export function joinUrl(baseUrl, relativePath)
{
    return `${String(baseUrl).replace(/\/+$/u, "")}/${String(relativePath).replace(/^\/+/, "")}`;
}

/**
 * Recursively freezes an object graph while safely retaining repeated
 * references.
 *
 * @template T
 * @param {T} value Value to freeze; a primitive is returned unchanged.
 * @param {Set<object>} [seen=new Set()] Objects already visited, so cycles and shared nodes are frozen once.
 * @returns {T} The same value, frozen when it is an object.
 */
export function freezeData(value, seen = new Set())
{
    if (!value || typeof value !== "object" || seen.has(value))
    {
        return value;
    }

    seen.add(value);

    for (const item of Object.values(value))
    {
        freezeData(item, seen);
    }

    return Object.freeze(value);
}

/**
 * Rejects an unsuccessful fetch response with URL and status context.
 *
 * The error carries `statusCode`, the status this service answers with: 404 when the source answered 404, 502 for
 * any other failure. `upstreamStatus` keeps what the source said, so a 403 is not reported as the tool's own fault.
 *
 * @param {Response} response Fetch response.
 * @param {string} url Requested URL, used in the error message.
 * @throws {Error} When the response is not `ok`.
 */
export function assertOkResponse(response, url)
{
    if (!response.ok)
    {
        const error = new Error(`Failed to fetch ${url}: ${response.status}`);

        error.statusCode = response.status === 404 ? 404 : 502;
        error.upstreamStatus = response.status;
        throw error;
    }
}

/**
 * Copies the visible byte window into a standalone ArrayBuffer.
 *
 * @param {Uint8Array} bytes Bytes to copy; only the view's window is copied.
 * @returns {ArrayBuffer} A new buffer holding exactly those bytes.
 */
export function toArrayBuffer(bytes)
{
    const buffer = Buffer.from(bytes);

    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

/**
 * Returns how long an observation of the latest build stays good.
 *
 * The rule now lives in `src/build/CjsToolBuildSchedule.js`, which the build
 * authority owns; this stays as the name two callers already use.
 *
 * It moved so the build authority owns it, not because it was wrong: 09:00-12:00
 * UTC bracketed the real window, which is 11:00-12:00 EVE time (UTC).
 *
 * @param {number} [value=Date.now()] Observation time, in epoch milliseconds.
 * @returns {number} Milliseconds before upstream is asked again.
 * @throws {TypeError} When the time is not a finite number.
 */
export function getEveLatestBuildCacheTTL(value = Date.now())
{
    return NextCheckDelay({ now: Number(value) });
}

/**
 * Converts a plain generated JSON tree to upstream-style snake_case keys,
 * recursing through arrays and objects; `IDs` becomes `ids` and digit runs
 * are split off with underscores.
 *
 * @param {JsonValue} value JSON value; primitives are returned unchanged.
 * @returns {JsonValue} A new tree with snake_case keys.
 * @throws {Error} When two keys of one object convert to the same snake_case key.
 */
export function toSnakeCaseValue(value)
{
    if (Array.isArray(value))
    {
        return value.map(toSnakeCaseValue);
    }

    if (!value || typeof value !== "object")
    {
        return value;
    }

    const output = {};

    for (const [ key, item ] of Object.entries(value))
    {
        const normalized = String(key)
            .replace(/IDs\b/gu, "Ids")
            .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1_$2")
            .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
            .replace(/([A-Za-z])(\d+)/gu, "$1_$2")
            .replace(/(\d+)([A-Za-z])/gu, "$1_$2")
            .toLowerCase();

        if (Object.hasOwn(output, normalized))
        {
            throw new Error(`Generated API key collision: ${key} -> ${normalized}`);
        }

        output[normalized] = toSnakeCaseValue(item);
    }

    return output;
}
