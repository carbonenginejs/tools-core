import { normalizeTargetId } from "../../target/CjsToolTarget.js";
import {
    normalizeGame,
    normalizeProviderId,
} from "../../indexing/CjsToolIndexTargetProfile.js";
import { ProjectRecords } from "./projectRecords.js";

/** @typedef {import("@carbonenginejs/runtime/resource/formats/fsd/64").CjsFsd64SchemaReader} CjsFsd64SchemaReader */
/** @typedef {import("../../utils.js").JsonValue} JsonValue */

/**
 * Immutable policy for assembling one target's exact-build SDE.
 *
 * Target selects the profile. Game and provider are provenance metadata only;
 * neither is consulted to choose sources, readers, projections or outputs.
 */
export class CjsToolSdeBuildProfile
{

    #derivations = null;

    #projectors = null;

    #readers = null;

    #sources = null;

    /**
     * Creates a SDE build sde build profile from caller-supplied configuration.
     *
     * @param {object} [data={}] Profile data.
     * @param {string} data.target The target ID.
     * @param {string} data.game The game, as provenance.
     * @param {string} data.provider The provider, as provenance.
     * @param {Array<object>} data.sources Source descriptors, each naming a unique
     *   `table` with its `path`, `container` and `required`.
     * @param {Object<string, CjsFsd64SchemaReader>} [data.readers={}] Table readers by table name.
     * @param {Object<string, object>} [data.projections={}] Record projections by
     *   table name.
     * @param {Object<string, function(object, object): object>} [data.projectors={}]
     *   Projection functions by table name, preferred over a projection.
     * @param {Array<{name: string, Build: function(object): (object|null|Promise<object|null>)}>} [data.derivations=[]]
     *   Named derivations run after the import.
     * @throws {TypeError} When the identity is invalid, there are no sources, a
     *   source, reader, projector or derivation is malformed, or a name repeats.
     */
    constructor(data = {})
    {
        this.target = normalizeTargetId(data.target);
        this.game = normalizeGame(data.game);
        this.provider = normalizeProviderId(data.provider);
        this.#sources = NormalizeSources(data.sources ?? []);
        this.#readers = NormalizeNamedValues(data.readers ?? {}, "reader");
        this.projections = NormalizeNamedValues(data.projections ?? {}, "projection");
        this.#projectors = NormalizeFunctions(data.projectors ?? {}, "projector");
        this.#derivations = NormalizeDerivations(data.derivations ?? []);

        Object.freeze(this);
    }

    /**
     * Returns all source descriptors in deterministic declaration order.
     *
     * @returns {ReadonlyArray<object>} The frozen descriptors.
     */
    ListSources()
    {
        return Object.freeze([ ...this.#sources.values() ]);
    }

    /**
     * Returns one source descriptor, or null when this profile does not supply it.
     *
     * @param {string} table The table name.
     * @returns {object|null} The frozen descriptor.
     * @throws {TypeError} When the name is invalid.
     */
    GetSource(table)
    {
        return this.#sources.get(NormalizeName(table, "table")) ?? null;
    }

    /**
     * Returns all source descriptors carried by one container family.
     *
     * @param {string|null} container The container family, or null for sources
     *   with no client container.
     * @returns {ReadonlyArray<object>} The frozen descriptors.
     * @throws {TypeError} When the name is invalid.
     */
    SourcesByContainer(container)
    {
        const value = container === null ? null : NormalizeName(container, "container");

        return Object.freeze(this.ListSources().filter(source => source.container === value));
    }

    /**
     * Returns the reviewed reader selection for a table, or null.
     *
     * @param {string} table The table name.
     * @returns {CjsFsd64SchemaReader|null} The table's reader.
     * @throws {TypeError} When the name is invalid.
     */
    GetReader(table)
    {
        return this.#readers[NormalizeName(table, "table")] ?? null;
    }

    /**
     * Projects decoded records according to this target profile.
     *
     * A projector function wins, then a projection; a table with neither is
     * returned unchanged.
     *
     * @param {string} table The table name.
     * @param {Object<string, Object<string, JsonValue>>} records Decoded records keyed by ID.
     * @param {object} [context={}] Projection context, such as `localization`
     *   and `language`.
     * @returns {Object<string, Object<string, JsonValue>>} The projected records.
     * @throws {TypeError} When the name is invalid.
     */
    Project(table, records, context = {})
    {
        const name = NormalizeName(table, "table");
        const projector = this.#projectors[name];

        if (projector) return projector(records, context);

        const projection = this.projections[name];

        return projection ? ProjectRecords(records, projection, context) : records;
    }

    /**
     * Runs profile-specific named derivations after the canonical import.
     *
     * A derivation that answers null or undefined writes nothing.
     *
     * @param {object} context Handed to each derivation's `Build`.
     * @returns {Promise<ReadonlyArray<{name: string, document: object}>>} The frozen
     *   documents, in declaration order.
     */
    async RunDerivations(context)
    {
        const documents = [];

        for (const derivation of this.#derivations)
        {
            const document = await derivation.Build(context);

            if (document !== null && document !== undefined)
            {
                documents.push(Object.freeze({ name: derivation.name, document }));
            }
        }

        return Object.freeze(documents);
    }

    /**
     * Returns public, serializable profile metadata.
     *
     * @returns {{target: string, game: string, provider: string, sources: ReadonlyArray<object>, derivations: Array<string>}}
     *   The identity, the source descriptors and the derivation names.
     */
    toJSON()
    {
        return {
            target: this.target,
            game: this.game,
            provider: this.provider,
            sources: this.ListSources(),
            derivations: this.#derivations.map(({ name }) => name),
        };
    }

    /**
     * Creates a validated profile or target value from plain caller input.
     *
     * @param {CjsToolSdeBuildProfile|object} value A profile, returned as is, or
     *   profile data.
     * @returns {CjsToolSdeBuildProfile} The profile.
     * @throws {TypeError} When the data is invalid.
     */
    static from(value)
    {
        return value instanceof this ? value : new this(value);
    }

}

function NormalizeSources(values)
{
    if (!Array.isArray(values))
    {
        throw new TypeError("SDE build profile sources must be an array");
    }

    const result = new Map();

    for (const value of values)
    {
        if (!value || typeof value !== "object" || Array.isArray(value))
        {
            throw new TypeError("SDE build profile source must be an object");
        }

        const table = NormalizeName(value.table, "table");

        if (result.has(table))
        {
            throw new TypeError(`Duplicate SDE build source: ${table}`);
        }

        result.set(table, Object.freeze({
            ...value,
            table,
            path: value.path === null ? null : String(value.path),
            container: value.container === null
                ? null
                : NormalizeName(value.container, "container"),
            required: value.required === true,
        }));
    }

    if (!result.size)
    {
        throw new TypeError("SDE build profile requires at least one source");
    }

    return result;
}

function NormalizeNamedValues(value, label)
{
    if (!value || typeof value !== "object" || Array.isArray(value))
    {
        throw new TypeError(`SDE build profile ${label}s must be an object`);
    }

    return Object.freeze(Object.fromEntries(Object.entries(value).map(([ name, item ]) => [
        NormalizeName(name, `${label} table`),
        item,
    ])));
}

function NormalizeFunctions(value, label)
{
    const result = NormalizeNamedValues(value, label);

    for (const [ name, item ] of Object.entries(result))
    {
        if (typeof item !== "function")
        {
            throw new TypeError(`SDE build profile ${label} ${name} must be a function`);
        }
    }

    return result;
}

function NormalizeDerivations(value)
{
    if (!Array.isArray(value))
    {
        throw new TypeError("SDE build profile derivations must be an array");
    }

    const names = new Set();

    return Object.freeze(value.map(item =>
    {
        if (!item || typeof item !== "object" || Array.isArray(item))
        {
            throw new TypeError("SDE build profile derivation must be an object");
        }

        const name = NormalizeName(item.name, "derivation");

        if (names.has(name))
        {
            throw new TypeError(`Duplicate SDE build derivation: ${name}`);
        }
        if (typeof item.Build !== "function")
        {
            throw new TypeError(`SDE build derivation ${name} requires Build()`);
        }

        names.add(name);
        return Object.freeze({ name, Build: item.Build });
    }));
}

function NormalizeName(value, label)
{
    const name = String(value ?? "").trim();

    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(name))
    {
        throw new TypeError(`Invalid SDE build ${label}: ${value}`);
    }

    return name;
}
