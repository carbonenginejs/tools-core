/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * Compares numeric SDE identities without losing deterministic string fallback.
 * Two safe integers compare numerically; anything else compares as text.
 *
 * @param {number|string} left First identity.
 * @param {number|string} right Second identity.
 * @returns {number} Negative, zero or positive, as `Array.prototype.sort` expects.
 */
export function compareIds(left, right)
{
    const leftNumber = Number(left);
    const rightNumber = Number(right);

    if (Number.isSafeInteger(leftNumber) && Number.isSafeInteger(rightNumber))
    {
        return leftNumber - rightNumber;
    }

    return CompareText(String(left), String(right));
}

/**
 * Converts one official numeric identity into its public JSON representation.
 *
 * @param {number|string} value Identity, converted with `Number`.
 * @param {string} [label="SDE identity"] Name of the identity, used in the error message.
 * @returns {number} The identity as a non-negative safe integer.
 * @throws {TypeError} When the value is not a non-negative safe integer.
 */
export function normalizeId(value, label = "SDE identity")
{
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id < 0)
    {
        throw new TypeError(`${label} must be a non-negative safe integer: ${value}`);
    }

    return id;
}

/**
 * Returns deterministic entries from one prepared SDE table, sorted by
 * identity. A record's `_key` wins over its table key.
 *
 * @param {Map<(number|string), Object<string, JsonValue>>|Array<Object<string, JsonValue>>|Object<string, Object<string, JsonValue>>} value Table as a Map, an array of keyed
 * records, or an object keyed by identity.
 * @param {string} label Table name, used in error messages.
 * @returns {Array<[number, Object<string, JsonValue>]>} `[id, record]` pairs.
 * @throws {TypeError} When the table has another shape, a record is not an object, or an identity is invalid.
 */
export function tableEntries(value, label)
{
    let entries;

    if (value instanceof Map)
    {
        entries = [ ...value.entries() ];
    }
    else if (Array.isArray(value))
    {
        entries = value.map((record) => [ record?._key, record ]);
    }
    else if (value && typeof value === "object")
    {
        entries = Object.entries(value);
    }
    else
    {
        throw new TypeError(`${label} must be an object, array, or Map`);
    }

    return entries.map(([ key, record ]) =>
    {
        if (!record || typeof record !== "object" || Array.isArray(record))
        {
            throw new TypeError(`${label} record ${key} must be an object`);
        }

        const id = normalizeId(record._key ?? key, `${label} record ID`);

        return [ id, record ];
    }).sort(([ left ], [ right ]) => compareIds(left, right));
}

/**
 * Builds an ID-addressable JSON object while replacing the transport `_key`.
 * Each record is transformed, stamped with its identity under `idField`, and
 * key-sorted.
 *
 * @param {Map<(number|string), Object<string, JsonValue>>|Array<Object<string, JsonValue>>|Object<string, Object<string, JsonValue>>} value Prepared SDE table.
 * @param {string} label Table name, used in error messages.
 * @param {string} idField Field each output record carries its identity in.
 * @param {?function(Object<string, JsonValue>, number): ?Object<string, JsonValue>} [transform=null] Maps a record, without `_key`, and its identity to
 * the output record.
 * @param {object} [options={}] Mapping options.
 * @param {boolean} [options.omitNull=false] Leave out records the transform maps to null.
 * @returns {Object<string, Object<string, JsonValue>>} Output records keyed by identity.
 * @throws {TypeError} When the table or a record identity is invalid.
 */
export function mapRecords(value, label, idField, transform = null, options = {})
{
    const output = {};

    for (const [ id, source ] of tableEntries(value, label))
    {
        const { _key, ...record } = source;
        const transformed = transform ? transform(record, id) : record;

        if (transformed === null && options.omitNull === true)
        {
            continue;
        }

        output[id] = sortValue({
            [idField]: id,
            ...transformed,
        });
    }

    return output;
}

/**
 * Normalizes the official `_key`/`_value` pair-array representation.
 *
 * @param {unknown} value Pair array; anything that is not an array gives no pairs.
 * @param {string} keyField Field name for each pair's identity.
 * @param {string} valueField Field name for each pair's value.
 * @returns {Array<Object<string, JsonValue>>} `{ [keyField]: id, [valueField]: value }` records, sorted by identity.
 * @throws {TypeError} When a pair's `_key` is not a non-negative safe integer.
 */
export function normalizePairs(value, keyField, valueField)
{
    if (!Array.isArray(value))
    {
        return [];
    }

    return value.map((entry) => ({
        [keyField]: normalizeId(entry?._key, keyField),
        [valueField]: sortValue(entry?._value),
    })).sort((left, right) => compareIds(left[keyField], right[keyField]));
}

/**
 * Sorts and de-duplicates one numeric ID array.
 *
 * @param {?Array<number|string>} [value] Identities; absent gives an empty array.
 * @param {string} label Name of the array, used in error messages.
 * @returns {number[]} Distinct identities, sorted.
 * @throws {TypeError} When the value is not an array, or an identity is invalid.
 */
export function normalizeIdArray(value, label)
{
    if (value === undefined || value === null)
    {
        return [];
    }

    if (!Array.isArray(value))
    {
        throw new TypeError(`${label} must be an array`);
    }

    return [ ...new Set(value.map(item => normalizeId(item, label))) ].sort(compareIds);
}

/**
 * Normalizes one numeric ID array while preserving authored sequence. A
 * repeated identity keeps its first position.
 *
 * @param {?Array<number|string>} [value] Identities; absent gives an empty array.
 * @param {string} label Name of the array, used in error messages.
 * @returns {number[]} Distinct identities, in authored order.
 * @throws {TypeError} When the value is not an array, or an identity is invalid.
 */
export function normalizeOrderedIdArray(value, label)
{
    if (value === undefined || value === null)
    {
        return [];
    }

    if (!Array.isArray(value))
    {
        throw new TypeError(`${label} must be an array`);
    }

    return [ ...new Set(value.map(item => normalizeId(item, label))) ];
}

/**
 * Recursively sorts object keys without changing authored array order. Keys
 * holding `undefined` are dropped.
 *
 * @param {JsonValue} value JSON-like value; primitives are returned unchanged.
 * @returns {JsonValue} A new value with every object's keys in sorted order.
 */
export function sortValue(value)
{
    if (Array.isArray(value))
    {
        return value.map(sortValue);
    }

    if (!value || typeof value !== "object")
    {
        return value;
    }

    const output = {};

    for (const key of Object.keys(value).sort(CompareText))
    {
        if (value[key] !== undefined)
        {
            output[key] = sortValue(value[key]);
        }
    }

    return output;
}

/**
 * Returns the extension-free final segment of one authored resource path.
 *
 * @param {?string} value Resource path.
 * @returns {string} The final segment without its extension; empty for an absent path.
 */
export function resourceBaseName(value)
{
    const name = String(value ?? "").split("/").pop() ?? "";
    const separator = name.lastIndexOf(".");

    return separator > 0 ? name.slice(0, separator) : name;
}

/**
 * Converts current projection labels to Carbon texture address-mode values.
 *
 * @param {string} value `clamp-to-border`, `clamp-to-edge` or `repeat`, matched case-insensitively.
 * @returns {number} The address mode: 4, 3 or 1.
 * @throws {Error} When the label is not one of those.
 */
export function projectionAddressMode(value)
{
    const modes = {
        "clamp-to-border": 4,
        "clamp-to-edge": 3,
        repeat: 1,
    };
    const key = String(value ?? "").trim().toLowerCase();

    if (!Object.hasOwn(modes, key))
    {
        throw new Error(`Unsupported SKINR projection type: ${value}`);
    }

    return modes[key];
}

/**
 * Converts current projection labels to authored SOF projection types.
 *
 * This is the form an EveSOFDataPattern layer stores - `projectionTypeU/V` -
 * NOT the address mode above. The two are one substitution apart and it is
 * worth keeping both: consumers assembling a pattern want this one, consumers
 * setting a sampler want the other.
 *
 * Equivalent to composing projectionAddressMode() with ccpwgl's
 * EveSOFDataPatternLayer.FromAddressMode (4 -> 2, 3 -> 1, else 0), stated
 * directly so a generated pattern does not have to round-trip through a
 * vocabulary it never uses.
 *
 * @param {string} value `clamp-to-border`, `clamp-to-edge` or `repeat`, matched case-insensitively.
 * @returns {number} The SOF projection type: 2, 1 or 0.
 * @throws {Error} When the label is not one of those.
 */
export function projectionType(value)
{
    const types = {
        "clamp-to-border": 2,
        "clamp-to-edge": 1,
        repeat: 0,
    };
    const key = String(value ?? "").trim().toLowerCase();

    if (!Object.hasOwn(types, key))
    {
        throw new Error(`Unsupported SKINR projection type: ${value}`);
    }

    return types[key];
}

/**
 * Validates a SKINR pattern blend mode.
 *
 * These five are the whole vocabulary a payload may carry, and they are not in
 * the SDE - the value is authored, not derived, so there is no table to
 * check it against at build time. `normal` is the overlay blend.
 *
 * They are lowercase and the consuming runtime upper-cases and substitutes
 * separators before matching, so no rename is needed. What does NOT survive is
 * anything outside the set: the runtime's lookup falls back to 0 for an
 * unrecognised string, so an unknown blend mode arrives looking exactly like a
 * deliberate `normal`. Rejecting it here turns that into a build failure - the
 * one place it can still be noticed.
 *
 * @param {?string} value Authored blend mode, matched case-insensitively.
 * @param {string} [fallback="normal"] Blend mode returned when the value is blank.
 * @returns {string} The lower-case blend mode, or the fallback.
 * @throws {Error} When the value is not one of the five known modes.
 */
export function patternBlendMode(value, fallback = "normal")
{
    const key = String(value ?? "").trim().toLowerCase();

    if (!key) return fallback;

    const known = new Set([
        "normal",
        "subtract",
        "exclusion",
        "nested",
        "nested_inverted",
    ]);

    if (!known.has(key))
    {
        throw new Error(`Unsupported SKINR pattern blend mode: ${value}`);
    }

    return key;
}

/**
 * Requires one ID-addressable record used by a generated join.
 *
 * @param {Object<string, Object<string, JsonValue>>} records Records keyed by identity.
 * @param {number|string} id Identity to look up.
 * @param {string} label Record kind, used in the error message.
 * @returns {Object<string, JsonValue>} The record.
 * @throws {Error} When no record has the identity.
 */
export function requireRecord(records, id, label)
{
    const record = records[id];

    if (!record)
    {
        throw new Error(`${label} ${id} not found`);
    }

    return record;
}

/**
 * Normalizes the exact source identity embedded in every generated library.
 * The target and provider are lower-cased and every field is trimmed.
 *
 * @param {object} options Build options carrying the source identity.
 * @param {string} options.sourceTarget Target the library comes from.
 * @param {string} options.sourceGame Game the library comes from.
 * @param {string} options.sourceProvider Provider the library comes from.
 * @param {string|number} options.sourceBuild Exact numeric build the library comes from.
 * @param {string} label Library name, used in error messages.
 * @returns {{sourceTarget: string, sourceGame: string, sourceProvider: string, sourceBuild: string}} The identity.
 * @throws {TypeError} When the target, game or provider is missing, or the build is not numeric.
 */
export function normalizeSourceIdentity(options, label)
{
    const identity = {
        sourceTarget: String(options.sourceTarget ?? "").trim().toLowerCase(),
        sourceGame: String(options.sourceGame ?? "").trim(),
        sourceProvider: String(options.sourceProvider ?? "").trim().toLowerCase(),
        sourceBuild: String(options.sourceBuild ?? "").trim(),
    };

    if (!identity.sourceTarget || !identity.sourceGame || !identity.sourceProvider)
    {
        throw new TypeError(`${label} requires target, game, and provider source identity`);
    }

    if (!/^\d+$/u.test(identity.sourceBuild))
    {
        throw new TypeError(`${label} requires an exact numeric source build`);
    }

    return identity;
}

function CompareText(left, right)
{
    return left < right ? -1 : left > right ? 1 : 0;
}
