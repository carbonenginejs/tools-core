import { EveSOF } from "@carbonenginejs/runtime/sof";
import { CjsToolCache } from "./cache/CjsToolCache.js";
import { PrepareSofDefaults } from "./sof/ExpandSofDefaults.js";

/**
 * Public Node composition root for cache, identity, and graph tooling.
 *
 * The SDE adapter is any object with `ResolveDna(selection)`; the usual one is
 * a `CjsToolSde` over exact-build tables: `CjsToolSdeArchive.ResolveLatest()`
 * gives the build, `PrepareDatabase({ ...exact, databasePath })` the SQLite
 * store, and its `LoadTables(names)` the `CjsToolSde` input. Output shapes: `BuildSofValues*` returns the plain runtime model values
 * (recommended); `BuildSofExpandedValuesAsync` returns the same graph with
 * registered class defaults filled in for offline consumers. The `BuildType*`
 * forms resolve a selection first.
 */
export class CjsToolCore
{

    /**
     * Creates a composition facade over injected SDE and SOF services.
     *
     * @param {object} [options={}] Injected services; each one missing gets its default.
     * @param {CjsToolCache} [options.cache] Cache to use; a new `CjsToolCache` when absent.
     * @param {string} [options.cacheDirectory] Cache root for the default `CjsToolCache`.
     * @param {?object} [options.sde=null] SDE adapter with `ResolveDna(selection)`.
     * @param {EveSOF} [options.sof] SOF builder; a new `EveSOF` when absent.
     * @param {function(): Promise<unknown>} [options.prepareSofDefaults] Loads the class defaults the expanded
     * values need; its result is not used. `PrepareSofDefaults` when absent.
     */
    constructor(options = {})
    {
        this.cache = options.cache || new CjsToolCache(options.cacheDirectory);
        this.sde = options.sde || null;
        this.sof = options.sof || new EveSOF();
        this.prepareSofDefaults = options.prepareSofDefaults || PrepareSofDefaults;
    }

    /**
     * Resolves a type/graphic/skin selection into one SOF DNA string through
     * the injected SDE adapter, which must answer synchronously.
     *
     * @param {object} selection Selection the SDE adapter's `ResolveDna` takes.
     * @returns {string} The trimmed SOF DNA.
     * @throws {Error} When no SDE adapter with `ResolveDna` is set.
     * @throws {TypeError} When the adapter answers with a promise, or with no DNA.
     */
    ResolveDna(selection)
    {
        if (!this.sde || typeof this.sde.ResolveDna !== "function")
        {
            throw new Error("CjsToolCore requires an SDE adapter with ResolveDna(selection)");
        }

        const dna = this.sde.ResolveDna(selection);

        if (dna && typeof dna.then === "function")
        {
            throw new TypeError("CjsToolCore.ResolveDna received an asynchronous SDE result");
        }

        return RequireDna(dna);
    }

    /**
     * Resolves a type/graphic/skin selection asynchronously into SOF DNA; the
     * SDE adapter may answer with a value or a promise.
     *
     * @param {object} selection Selection the SDE adapter's `ResolveDna` takes.
     * @returns {Promise<string>} The trimmed SOF DNA.
     * @throws {Error} When no SDE adapter with `ResolveDna` is set.
     * @throws {TypeError} When the adapter yields no DNA.
     */
    async ResolveDnaAsync(selection)
    {
        if (!this.sde || typeof this.sde.ResolveDna !== "function")
        {
            throw new Error("CjsToolCore requires an SDE adapter with ResolveDna(selection)");
        }

        return RequireDna(await this.sde.ResolveDna(selection));
    }

    /**
     * Returns the recommended SOF boundary: one plain model-values graph, the
     * same JSON-compatible object a hydrated root's GetValues returns. Nested
     * values, `_type` on polymorphic nodes, `_id`/`_ref` only for shared
     * identity — no node table, `kind`/`fields` records, or `raw` payloads.
     *
     * @param {string} dna SOF DNA to build.
     * @param {object} [options={}] Build options, passed to the SOF layer's `BuildValuesFromDNA`.
     * @returns {Promise<?object>} The model-values graph, or null when the DNA builds nothing.
     * @throws {TypeError} When the DNA is empty, or the SOF layer returns no model-values object.
     */
    async BuildSofValues(dna, options = {})
    {
        return ValidateValues(await this.sof.BuildValuesFromDNA(RequireDna(dna), options));
    }

    /**
     * Returns the complete async plain model-values graph for one SOF DNA,
     * checked to be an object with a root `_type`.
     *
     * @param {string} dna SOF DNA to build.
     * @param {object} [options={}] Build options, passed to the SOF layer's `BuildValuesFromDNA`.
     * @returns {Promise<?object>} The model-values graph, or null when the DNA builds nothing.
     * @throws {TypeError} When the DNA is empty, or the SOF layer returns no model-values object.
     */
    async BuildSofValuesAsync(dna, options = {})
    {
        return ValidateValues(await this.sof.BuildValuesFromDNA(
            RequireDna(dna),
            options,
        ));
    }

    /**
     * Returns async SOF values with registered class defaults filled in. Loads
     * the class defaults first, then builds with `populateDefaults` set.
     *
     * @param {string} dna SOF DNA to build.
     * @param {object} [options={}] Build options; `populateDefaults` is forced on.
     * @returns {Promise<?object>} The expanded model-values graph, or null when the DNA builds nothing.
     */
    async BuildSofExpandedValuesAsync(dna, options = {})
    {
        await this.prepareSofDefaults();
        return this.BuildSofValuesAsync(dna, {
            ...options,
            populateDefaults: true,
        });
    }

    /**
     * Resolves a prepared identity selection synchronously and builds its SOF
     * values.
     *
     * @param {object} selection Selection the SDE adapter's `ResolveDna` takes.
     * @param {object} [options={}] Build options, passed to `BuildSofValues`.
     * @returns {Promise<?object>} The model-values graph, or null when the DNA builds nothing.
     */
    async BuildTypeSofValues(selection, options = {})
    {
        return this.BuildSofValues(this.ResolveDna(selection), options);
    }

    /**
     * Asynchronously resolves an identity selection and builds its values.
     *
     * @param {object} selection Selection the SDE adapter's `ResolveDna` takes.
     * @param {object} [options={}] Build options, passed to `BuildSofValuesAsync`.
     * @returns {Promise<?object>} The model-values graph, or null when the DNA builds nothing.
     */
    async BuildTypeSofValuesAsync(selection, options = {})
    {
        return this.BuildSofValuesAsync(await this.ResolveDnaAsync(selection), options);
    }

    /**
     * Resolves a prepared identity selection and expands its SOF defaults.
     *
     * @param {object} selection Selection the SDE adapter's `ResolveDna` takes.
     * @param {object} [options={}] Build options, passed to `BuildSofExpandedValuesAsync`.
     * @returns {Promise<?object>} The expanded model-values graph, or null when the DNA builds nothing.
     */
    async BuildTypeSofExpandedValuesAsync(selection, options = {})
    {
        return this.BuildSofExpandedValuesAsync(
            await this.ResolveDnaAsync(selection),
            options,
        );
    }

}

function RequireDna(value)
{
    const dna = String(value || "").trim();

    if (!dna)
    {
        throw new TypeError("SOF DNA must be a non-empty string");
    }

    return dna;
}

function ValidateValues(value)
{
    if (value === null)
    {
        return null;
    }

    if (!value || typeof value !== "object" || Array.isArray(value))
    {
        throw new TypeError("The runtime SOF layer must return a model-values object or null");
    }

    if (typeof value._type !== "string" || !value._type)
    {
        throw new TypeError("SOF model values must carry a root _type");
    }

    return value;
}
