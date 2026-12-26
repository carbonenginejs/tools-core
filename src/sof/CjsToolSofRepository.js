import { blue } from "@carbonenginejs/runtime/blue";
import { EveSOF, EveSOFDNA } from "@carbonenginejs/runtime/sof";
import { CjsToolBlueHost } from "../indexing/CjsToolBlueHost.js";
import { CjsToolBuildSof } from "./CjsToolBuildSof.js";
import { PrepareSofDefaults } from "./ExpandSofDefaults.js";

const SOF_BASE_PATH = "res:/dx9/model/spaceobjectfactory";
const SOF_DATA_PATH = "res:/dx9/model/spaceobjectfactory/data.black";
const SOF_LOAD_MODES = new Set([ "lazy", "full" ]);
const CATALOGS = Object.freeze({
    hull: Object.freeze({ directory: "hulls", fetch: "FetchHull", has: "HasHullData", list: "ListHullDataNames" }),
    faction: Object.freeze({ directory: "factions", fetch: "FetchFaction", has: "HasFactionData", list: "ListFactionDataNames" }),
    race: Object.freeze({ directory: "races", fetch: "FetchRace", has: "HasRaceData", list: "ListRaceDataNames" }),
    material: Object.freeze({ directory: "materials", fetch: "FetchMaterial", has: "HasMaterialData", list: "ListMaterialDataNames" }),
    layout: Object.freeze({ directory: "layouts", fetch: "FetchLayout", has: "HasLayoutData", list: "ListLayoutDataNames" }),
    pattern: Object.freeze({ directory: "patterns", fetch: "FetchPattern", has: "HasPatternData", list: "ListPatternDataNames" }),
});

/** Cached exact-build SOF catalogs opened from composed index sources. */
export class CjsToolSofRepository
{

    #catalogs = null;

    #memory = null;

    #createSof = null;

    #loadMode = null;

    #maximumCatalogs = null;

    #prepareDefaults = null;

    #loadObject = null;

    /**
     * Creates a SOF repository from caller-supplied configuration.
     * `loadObject(source, resPath)` returns the object a SOF file holds; by default Blue's resMan loads it under the
     * build's own protocol (`CjsToolBlueHost.loadObject`), since SOF takes objects, never bytes
     * (EveSOFDataMgr::LoadData from BeResMan->LoadObject, EveSOFDataMgr.cpp:592-610).
     *
     * @param {object} [options={}] Repository services and settings.
     * @param {?import("../internal/CjsToolBuildCache.js").CjsToolBuildCache} [options.memory=null] Service build
     *   cache that holds the opened catalogs; a plain Map keeping the newest `maximumCatalogs` when null.
     * @param {function(object): Promise<EveSOF>} [options.createSof=CreateRuntimeSof] Creates the build's SOF from
     *   `{ source, data, resFileIndex }` in full mode or `{ source, lazyData, resFileIndex }` in lazy mode.
     * @param {string} [options.loadMode="lazy"] `"lazy"` grows each catalog as records are asked for; `"full"`
     *   loads the whole `data.black`.
     * @param {number} [options.maximumCatalogs=4] Most catalogs kept without `memory`; a positive integer.
     * @param {function(): Promise<object>} [options.prepareDefaults=PrepareSofDefaults] Loads the graph-class
     *   families before a default-expanded build.
     * @param {function(object, string): Promise<object>} [options.loadObject=CjsToolBlueHost.loadObject] Returns
     *   the object the SOF file at a `res:` path of a source holds.
     * @throws {TypeError} When `createSof`, `loadObject` or `prepareDefaults` is not a function, `loadMode` is not
     *   `"lazy"` or `"full"`, or `maximumCatalogs` is not a positive integer.
     */
    constructor({
        memory = null,
        createSof = CreateRuntimeSof,
        loadMode = "lazy",
        maximumCatalogs = 4,
        prepareDefaults = PrepareSofDefaults,
        loadObject = CjsToolBlueHost.loadObject,
    } = {})
    {
        if (typeof createSof !== "function")
        {
            throw new TypeError("CjsToolSofRepository createSof must be a function");
        }

        if (typeof loadObject !== "function")
        {
            throw new TypeError("CjsToolSofRepository loadObject must be a function");
        }

        if (!SOF_LOAD_MODES.has(loadMode))
        {
            throw new TypeError(
                "CjsToolSofRepository loadMode must be \"lazy\" or \"full\"",
            );
        }

        if (typeof prepareDefaults !== "function")
        {
            throw new TypeError("CjsToolSofRepository prepareDefaults must be a function");
        }

        if (!Number.isSafeInteger(maximumCatalogs) || maximumCatalogs < 1)
        {
            throw new TypeError(
                "CjsToolSofRepository maximumCatalogs must be a positive integer",
            );
        }

        this.#memory = memory;
        this.#catalogs = memory ? memory.CreateMap("sof.catalogs",
            key => key.split("\0").slice(0, 2)) : new Map();
        this.#createSof = createSof;
        this.#loadMode = loadMode;
        this.#maximumCatalogs = maximumCatalogs;
        this.#prepareDefaults = prepareDefaults;
        this.#loadObject = loadObject;
        Object.freeze(this);
    }

    /**
     * Opens one exact composed source and decodes its SOF catalog once.
     *
     * @param {import("../indexing/CjsToolBlueHost.js").CjsToolBlueHostSource} source The exact-build index source.
     * @returns {Promise<CjsToolSofCatalog>} The catalog, shared by every open of the same target and build; a
     *   failed open is forgotten.
     * @throws {TypeError} When `source` lacks `Match`, `Fetch` or an exact target/build identity.
     */
    async OpenSource(source)
    {
        RequireSource(source);
        const key = CreateSourceKey(source);
        let loading = this.#catalogs.get(key);

        if (!loading)
        {
            loading = this.#OpenSource(source);
            this.#catalogs.set(key, loading);
            if (!this.#memory)
            {
                RetainNewest(this.#catalogs, this.#maximumCatalogs);
            }
            loading.catch(() =>
            {
                if (this.#catalogs.get(key) === loading)
                {
                    this.#catalogs.delete(key);
                }
            });
        }
        else
        {
            this.#catalogs.delete(key);
            this.#catalogs.set(key, loading);
        }

        return loading;
    }

    /**
     * Coordinates SOF repository open source behavior against current immutable
     * source evidence.
     *
     * @param {import("../indexing/CjsToolBlueHost.js").CjsToolBlueHostSource} source The exact-build index source.
     * @returns {Promise<CjsToolSofCatalog>} The catalog: the whole `data.black` in full mode, or one that grows as
     *   records are asked for in lazy mode.
     */
    async #OpenSource(source)
    {
        const resFileIndex = Object.freeze([...new Set(
            source.Match("res:/**", { root: "res" })
                .map(item => String(item.logicalPath).trim().toLowerCase())
                .filter(Boolean),
        )].sort((left, right) => left.localeCompare(right)));
        const catalogNames = CreateCatalogNames(resFileIndex);
        let library = null;
        let sof;

        if (this.#loadMode === "full")
        {
            sof = await this.#createSof({
                source,
                data: await this.#loadObject(source, SOF_DATA_PATH),
                resFileIndex,
            });
        }
        else
        {
            const indexed = new Set(resFileIndex);
            sof = await this.#createSof({
                source,
                lazyData: {
                    source: logicalPath => this.#loadObject(source, logicalPath),
                    // The index stands in for the monolithic catalog: a SOF data object
                    // it lacks resolves to absent, as Carbon's Get*Data returns nullptr
                    // for a name the catalog lacks (EveSOFDataMgr.cpp:201-333). The build
                    // carries on: a material falls back to the effect's own defaults,
                    // and a layout placement whose hull is absent is skipped.
                    exists: logicalPath => indexed.has(String(logicalPath).toLowerCase()),
                },
                resFileIndex,
            });
            await sof.Initialize(blue);
            library = (await sof.GetSofLibraryBuilder());
        }

        return new CjsToolSofCatalog({
            catalogNames,
            library,
            loadMode: this.#loadMode,
            source,
            sof,
            prepareDefaults: this.#prepareDefaults,
        });
    }

}

/** Read-only GPU-free SOF answers for one exact target/build. */
export class CjsToolSofCatalog
{

    #sof = null;

    #catalogNames = null;

    #library = null;

    #prepareDefaults = null;

    #onWarning = null;

    #allPatterns = null;

    /**
     * Creates one SOF catalog from caller-supplied configuration.
     *
     * @param {object} options Catalog inputs.
     * @param {Object<string, {names: string[], set: Set<string>}>} [options.catalogNames=CreateCatalogNames([])] The
     *   record file names the build's index holds, per catalog kind.
     * @param {?import("@carbonenginejs/runtime/sof").CjsSofLibraryBuilder} [options.library=null] The SOF's
     *   partial-catalog builder in lazy mode; null in full mode.
     * @param {string} [options.loadMode="full"] `"lazy"` or `"full"`.
     * @param {function(string): void} [options.onWarning=WriteWarning] Receives one line per skipped pattern file;
     *   anything but a function writes to stderr.
     * @param {function(): Promise<object>} [options.prepareDefaults=PrepareSofDefaults] Loads the graph-class
     *   families before a default-expanded build.
     * @param {import("../indexing/CjsToolBlueHost.js").CjsToolBlueHostSource} options.source The exact-build source;
     *   its `target`, `game`, `provider`, `buildRef`, `build` and `client` become the catalog's identity.
     * @param {EveSOF} options.sof The build's SOF.
     * @throws {TypeError} When `sof` is not an EveSOF, `loadMode` is not `"lazy"` or `"full"`, or `prepareDefaults`
     *   is not a function.
     */
    constructor({
        catalogNames = CreateCatalogNames([]),
        library = null,
        loadMode = "full",
        onWarning = WriteWarning,
        prepareDefaults = PrepareSofDefaults,
        source,
        sof,
    })
    {
        RequireSof(sof);

        if (!SOF_LOAD_MODES.has(loadMode))
        {
            throw new TypeError("CjsToolSofCatalog loadMode must be \"lazy\" or \"full\"");
        }

        if (typeof prepareDefaults !== "function")
        {
            throw new TypeError("CjsToolSofCatalog prepareDefaults must be a function");
        }

        this.target = source.target;
        this.game = source.game;
        this.provider = source.provider;
        this.buildRef = source.buildRef ?? source.build;
        this.build = source.build;
        this.client = source.client ?? null;
        this.loadMode = loadMode;
        this.#catalogNames = catalogNames;
        this.#library = library;
        this.#sof = sof;
        this.#prepareDefaults = prepareDefaults;
        this.#onWarning = typeof onWarning === "function" ? onWarning : WriteWarning;
        Object.freeze(this);
    }

    /**
     * Returns the hull names.
     *
     * @returns {string[]} The hull names: in the data's order in full mode, sorted and frozen in lazy mode.
     */
    ListHulls()
    {
        return this.#List("hull");
    }

    /**
     * Returns the faction names.
     *
     * @returns {string[]} The faction names: in the data's order in full mode, sorted and frozen in lazy mode.
     */
    ListFactions()
    {
        return this.#List("faction");
    }

    /**
     * Returns the race names.
     *
     * @returns {string[]} The race names: in the data's order in full mode, sorted and frozen in lazy mode.
     */
    ListRaces()
    {
        return this.#List("race");
    }

    /**
     * Returns the material names.
     *
     * @returns {string[]} The material names: in the data's order in full mode, sorted and frozen in lazy mode.
     */
    ListMaterials()
    {
        return this.#List("material");
    }

    /**
     * Returns the layout names.
     *
     * @returns {string[]} The layout names: in the data's order in full mode, sorted and frozen in lazy mode.
     */
    ListLayouts()
    {
        return this.#List("layout");
    }

    /**
     * Returns the pattern names.
     *
     * @returns {string[]} The pattern names: in the data's order in full mode, sorted and frozen in lazy mode.
     */
    ListPatterns()
    {
        return this.#List("pattern");
    }

    /**
     * Returns patterns applicable to one normalized hull selection.
     *
     * @param {string} hull The hull's name; case and surrounding spaces are ignored.
     * @returns {Promise<string[]|null>} The applicable pattern names, sorted, or null when the build has no such
     *   hull.
     */
    async ListHullPatterns(hull)
    {
        return this.ListHullPatternsAsync(hull);
    }

    /**
     * Loads one hull and every indexed pattern before listing applications.
     *
     * @param {string} hull The hull's name; case and surrounding spaces are ignored.
     * @returns {Promise<string[]|null>} The applicable pattern names, sorted, or null when the build has no such
     *   hull.
     */
    async ListHullPatternsAsync(hull)
    {
        if (this.#library)
        {
            if (!await this.#EnsureNamed("hull", hull)) return null;
            await this.#LoadAllPatterns();
        }

        const requested = NormalizeCatalogName(hull);
        const canonical = this.#sof.dataMgr.ListHullDataNames()
            .find(name => NormalizeCatalogName(name) === requested) ?? null;
        return canonical === null ? null : this.#sof.dataMgr.ListPatternDataNamesForHull(canonical);
    }

    /**
     * Loads every indexed pattern file once, keyed the way Carbon keys them.
     *
     * Carbon's EveSOFDataMgr::LoadPatternData keys a pattern by the object's
     * own name (`m_patternData[pattern->m_name]`), not by any file name, and a
     * bad entry is logged rather than failing the load. A file can name itself
     * differently from its file name (patterns/cny_2025_triglavian.black holds
     * cny_2026_triglavian), so each file is fetched by PATH, which publishes it
     * under its own name, and a failure is reported and skipped.
     *
     * @returns {Promise<void>} Settles once every pattern file has loaded or been skipped; the same promise on
     *   every call.
     */
    #LoadAllPatterns()
    {
        this.#allPatterns ??= (async () =>
        {
            const files = this.#catalogNames.pattern.names;
            const results = await Promise.allSettled(files.map(name =>
                this.#library.FetchPattern(CatalogPath("pattern", name))));

            results.forEach((result, index) =>
            {
                if (result.status === "rejected")
                {
                    this.#onWarning(`SOF pattern ${CatalogPath("pattern", files[index])} skipped: ${result.reason?.message ?? result.reason}`);
                }
            });
        })();
        return this.#allPatterns;
    }

    /**
     * Returns one hull record by canonical SOF name.
     *
     * @param {string} name The hull's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The hull's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetHull(name)
    {
        return this.#GetNamedAsync("hull", name);
    }

    /**
     * Loads and returns one hull record by canonical SOF name.
     *
     * @param {string} name The hull's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The hull's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetHullAsync(name)
    {
        return this.#GetNamedAsync("hull", name);
    }

    /**
     * Returns one faction record by canonical SOF name.
     *
     * @param {string} name The faction's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The faction's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetFaction(name)
    {
        return this.#GetNamedAsync("faction", name);
    }

    /**
     * Loads and returns one faction record by canonical SOF name.
     *
     * @param {string} name The faction's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The faction's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetFactionAsync(name)
    {
        return this.#GetNamedAsync("faction", name);
    }

    /**
     * Returns one race record by canonical SOF name.
     *
     * @param {string} name The race's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The race's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetRace(name)
    {
        return this.#GetNamedAsync("race", name);
    }

    /**
     * Loads and returns one race record by canonical SOF name.
     *
     * @param {string} name The race's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The race's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetRaceAsync(name)
    {
        return this.#GetNamedAsync("race", name);
    }

    /**
     * Returns one material record by canonical SOF name.
     *
     * @param {string} name The material's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The material's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetMaterial(name)
    {
        return this.#GetNamedAsync("material", name);
    }

    /**
     * Loads and returns one material record by canonical SOF name.
     *
     * @param {string} name The material's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The material's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetMaterialAsync(name)
    {
        return this.#GetNamedAsync("material", name);
    }

    /**
     * Returns one layout record by canonical SOF name.
     *
     * @param {string} name The layout's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The layout's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetLayout(name)
    {
        return this.#GetNamedAsync("layout", name);
    }

    /**
     * Loads and returns one layout record by canonical SOF name.
     *
     * @param {string} name The layout's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The layout's values, or null when the build has none by that name.
     * @throws {Error} In full load mode, which answers no record values.
     */
    async GetLayoutAsync(name)
    {
        return this.#GetNamedAsync("layout", name);
    }

    /**
     * Returns one hull-specific pattern projection by canonical names.
     *
     * @param {string} pattern The pattern's name; case and surrounding spaces are ignored.
     * @param {string} hull The hull's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The pattern's application for the hull as plain JSON values, or null when
     *   the pattern, the hull or the application is missing.
     */
    async GetPatternHull(pattern, hull)
    {
        return this.GetPatternHullAsync(pattern, hull);
    }

    /**
     * Loads the selected pattern and hull before returning their application.
     *
     * @param {string} pattern The pattern's name; case and surrounding spaces are ignored.
     * @param {string} hull The hull's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The pattern's application for the hull as plain JSON values, or null when
     *   the pattern, the hull or the application is missing.
     */
    async GetPatternHullAsync(pattern, hull)
    {
        if (this.#library)
        {
            const [ hasPattern, hasHull ] = await Promise.all([
                this.#EnsureNamed("pattern", pattern),
                this.#EnsureNamed("hull", hull),
            ]);
            if (!hasPattern || !hasHull) return null;
        }

        return this.#sof.dataMgr.GetPatternHullDataJson(pattern, hull);
    }

    /**
     * Parses one DNA string against the catalog without constructing runtime
     * objects.
     *
     * @param {string} dna The SOF DNA string.
     * @returns {Promise<{buildable: boolean, valid: boolean, error: string|null}>} Whether the DNA resolves,
     *   whether its content also validates, and the parse error, `"invalid-content"` when only validation failed,
     *   or null.
     * @throws {TypeError} When `dna` is empty, or, in lazy mode, lacks a hull, faction or race or has a malformed
     *   command.
     */
    async InspectDna(dna)
    {
        return this.InspectDnaAsync(dna);
    }

    /**
     * Loads essential root records and the optional layout closure. Runtime
     * reports failed layout resources at their own paths and retains siblings;
     * only essential failures reject inspection and become whole-DNA errors.
     *
     * @param {string} dna The SOF DNA string.
     * @returns {Promise<{buildable: boolean, valid: boolean, error: string|null}>} Whether the DNA resolves,
     *   whether its content also validates, and the parse error, `"invalid-content"` when only validation failed,
     *   or null.
     * @throws {TypeError} When `dna` is empty, or, in lazy mode, lacks a hull, faction or race or has a malformed
     *   command.
     */
    async InspectDnaAsync(dna)
    {
        const value = RequireDna(dna);

        if (this.#library)
        {
            const requirements = this.#library.constructor.ParseDnaRequirements(value);

            if (!this.#HasDnaRequirements(requirements))
            {
                // The exact index already proves essential data absent. Parse
                // the prepared catalog for its native invalid-selection result
                // without requesting a resource known not to exist.
                const selection = new EveSOFDNA();
                selection.Setup(value, this.#sof.dataMgr);
                const buildable = selection.IsValid();
                const valid = buildable && selection.ValidateContent();
                return { buildable, valid, error: selection.GetParseError() ?? (valid ? null : "invalid-content") };
            }

            await this.#library.EnsureFromDNA(value);
        }

        return this.#sof.InspectDna(value);
    }

    /**
     * Reports the visibility groups one DNA authors, declares, and resolves.
     *
     * @param {string} dna The SOF DNA string.
     * @returns {Promise<object|null>} The DNA's groups as `EveSOF.GetDnaVisibilityGroups` reports them, or null
     *   when the DNA is not buildable and valid.
     * @throws {TypeError} When `dna` is empty, or, in lazy mode, lacks a hull, faction or race or has a malformed
     *   command.
     */
    async GetDnaVisibilityGroups(dna)
    {
        return this.GetDnaVisibilityGroupsAsync(dna);
    }

    /**
     * Loads one DNA's catalog closure before reporting visibility groups.
     *
     * @param {string} dna The SOF DNA string.
     * @returns {Promise<object|null>} The DNA's groups as `EveSOF.GetDnaVisibilityGroups` reports them, or null
     *   when the DNA is not buildable and valid.
     * @throws {TypeError} When `dna` is empty, or, in lazy mode, lacks a hull, faction or race or has a malformed
     *   command.
     */
    async GetDnaVisibilityGroupsAsync(dna)
    {
        const inspection = await this.InspectDnaAsync(dna);
        return inspection.buildable && inspection.valid
            ? this.#sof.GetDnaVisibilityGroups(RequireDna(dna))
            : null;
    }

    /**
     * Builds the recommended SOF boundary: one plain model-values graph.
     *
     * No class registry is supplied or needed: the runtime SOF layer emits JSON. Only a DNA whose hull inlines
     * documents loads the graph classes, to read them (`CjsToolBuildSof`). A consumer that wants objects builds
     * them from the answer with the SOF's `BuildObjectFromValues(values)`, which needs every class the values name
     * registered.
     *
     * @param {string} dna The SOF DNA string.
     * @param {object} [options={}] Build options, as `EveSOF.BuildValuesFromDNA` takes them.
     * @returns {Promise<object|null>} The model-values root, or null when the DNA builds nothing.
     * @throws {TypeError} When `dna` is empty, or the SOF answers anything but a plain object or null.
     */
    async BuildValuesAsync(dna, options = {})
    {
        const value = RequireDna(dna);
        const values = await this.#sof.BuildValuesFromDNA(value, options);

        if (values === null)
        {
            return null;
        }

        if (!values || typeof values !== "object" || Array.isArray(values))
        {
            throw new TypeError(
                "The runtime SOF layer must return a plain model-values graph or null",
            );
        }

        return values;
    }

    /**
     * Builds sparse SOF values and overlays the registered Trinity/audio class
     * defaults by constructing without Initialize and writing all exposed values.
     *
     * @param {string} dna The SOF DNA string.
     * @param {object} [options={}] Build options, as `BuildValuesAsync` takes them; `populateDefaults` is always
     *   true.
     * @returns {Promise<object|null>} The model-values root with class defaults written, or null when the DNA
     *   builds nothing.
     * @throws {TypeError} When `dna` is empty, or the SOF answers anything but a plain object or null.
     */
    async BuildExpandedValuesAsync(dna, options = {})
    {
        await this.#prepareDefaults();
        return this.BuildValuesAsync(dna, {
            ...options,
            populateDefaults: true,
        });
    }

    /**
     * Returns the names of one catalog kind: the data manager's in full mode, and in lazy mode the source index's
     *   names with the loaded ones, sorted.
     *
     * @param {string} kind A catalog kind: hull, faction, race, material, layout or pattern.
     * @returns {string[]} The names: the data manager's list in full mode; with the index's names, sorted and
     *   frozen, in lazy mode.
     */
    #List(kind)
    {
        const config = CATALOGS[kind];

        if (!this.#library) return this.#sof.dataMgr[config.list]();

        return Object.freeze([...new Set([
            ...this.#catalogNames[kind].names,
            ...this.#sof.dataMgr[config.list](),
        ])].sort((left, right) => left.localeCompare(right)));
    }

    /**
     * Loads one indexed named record when it is not already present.
     *
     * @param {string} kind A catalog kind: hull, faction, race, material, layout or pattern.
     * @param {string} name The record's name; case and surrounding spaces are ignored.
     * @returns {Promise<boolean>} True when the record is already loaded or its indexed file has been fetched;
     *   false when neither the manager nor the index has the name.
     */
    async #EnsureNamed(kind, name)
    {
        const config = CATALOGS[kind];
        const value = NormalizeCatalogName(name);

        if (kind === "pattern") return this.#EnsurePattern(value);
        if (this.#sof.dataMgr[config.has](value)) return true;
        if (!this.#catalogNames[kind].set.has(value)) return false;

        await this.#library[config.fetch](value);
        return true;
    }

    /**
     * Loads one pattern by its Carbon key, the object's own name. A name that
     * is also a file name is fetched by path; a name no file carries (the
     * object inside a differently named file) needs every pattern loaded.
     *
     * @param {string} name The pattern's name, trimmed and lowercased.
     * @returns {Promise<boolean>} Whether a pattern of that name is loaded afterwards.
     */
    async #EnsurePattern(name)
    {
        const dataMgr = this.#sof.dataMgr;

        if (dataMgr.HasPatternData(name)) return true;
        if (this.#catalogNames.pattern.set.has(name))
        {
            try
            {
                await this.#library.FetchPattern(CatalogPath("pattern", name));
            }
            catch (error)
            {
                this.#onWarning(`SOF pattern ${CatalogPath("pattern", name)} skipped: ${error?.message ?? error}`);
            }
            if (dataMgr.HasPatternData(name)) return true;
        }
        await this.#LoadAllPatterns();
        return dataMgr.HasPatternData(name);
    }

    /**
     * One named record's values: the SOF library's Fetch<Kind>, a detached copy with `_type` on every object and
     * JavaScript member keys, or null. Full mode has no library, so it has no record values to answer.
     *
     * @param {string} kind A catalog kind: hull, faction, race, material, layout or pattern.
     * @param {string} name The record's name; case and surrounding spaces are ignored.
     * @returns {Promise<object|null>} The record's values, or null when the build has none by that name.
     * @throws {Error} In full load mode (`statusCode` 501).
     */
    async #GetNamedAsync(kind, name)
    {
        if (!this.#library)
        {
            const error = new Error(`SOF ${kind} records are answered only in lazy load mode`);

            error.statusCode = 501;
            throw error;
        }

        if (!await this.#EnsureNamed(kind, name)) return null;
        return this.#library[CATALOGS[kind].fetch](NormalizeCatalogName(name));
    }

    /**
     * Tests top-level DNA requests against the exact build's file catalog.
     *
     * @param {object} requirements The `hulls`, `faction`, `race`, `materials`, `patterns` and `layouts` one DNA
     *   needs, as `CjsSofLibraryBuilder.ParseDnaRequirements` gives them.
     * @returns {boolean} True when the index or the loaded manager holds every name.
     */
    #HasDnaRequirements(requirements)
    {
        return requirements.hulls.every(name => this.#HasNamed("hull", name))
            && this.#HasNamed("faction", requirements.faction)
            && this.#HasNamed("race", requirements.race)
            && requirements.materials.every(name => this.#HasNamed("material", name))
            && requirements.patterns.every(name => this.#HasNamed("pattern", name))
            && requirements.layouts.every(name => this.#HasNamed("layout", name));
    }

    /**
     * Tests one canonical name in the source index or loaded manager.
     *
     * @param {string} kind A catalog kind: hull, faction, race, material, layout or pattern.
     * @param {string} name The record's name; case and surrounding spaces are ignored.
     * @returns {boolean} True when the index or the loaded manager holds the name.
     */
    #HasNamed(kind, name)
    {
        const value = NormalizeCatalogName(name);
        return this.#catalogNames[kind].set.has(value)
            || this.#sof.dataMgr[CATALOGS[kind].list]().includes(value);
    }

}

/** The build's SOF, over its whole catalogue (`data`) or one that grows as records are asked for (`lazyData`). */
async function CreateRuntimeSof({ source, data, ...options })
{
    const sof = new CjsToolBuildSof(source);

    if (data !== undefined && !sof.dataMgr.SetData(data))
    {
        throw new TypeError(`No SOF catalog in ${SOF_DATA_PATH} of ${source.target} ${source.build}`);
    }

    return sof.Register(options);
}

function CreateCatalogNames(resFileIndex)
{
    return Object.freeze(Object.fromEntries(Object.entries(CATALOGS).map(([kind, config]) =>
    {
        const prefix = `${SOF_BASE_PATH}/${config.directory}/`;
        const names = [...new Set(resFileIndex.flatMap(value =>
        {
            const path = String(value ?? "").trim().toLowerCase();

            if (!path.startsWith(prefix) || !path.endsWith(".black")) return [];

            const name = path.slice(prefix.length, -".black".length);
            return name && !name.includes("/") ? [name] : [];
        }))].sort((left, right) => left.localeCompare(right));

        return [kind, Object.freeze({
            names: Object.freeze(names),
            set: new Set(names),
        })];
    })));
}

/** The res path of one indexed catalog file. */
function CatalogPath(kind, fileName)
{
    return `${SOF_BASE_PATH}/${CATALOGS[kind].directory}/${fileName}.black`;
}

/** The default warning sink: one line on stderr. */
function WriteWarning(message)
{
    process.stderr.write(`${message}\n`);
}

function NormalizeCatalogName(value)
{
    return String(value ?? "").trim().toLowerCase();
}

function RequireSource(source)
{
    if (!source || typeof source !== "object"
        || typeof source.Match !== "function"
        || typeof source.Fetch !== "function")
    {
        throw new TypeError(
            "CjsToolSofRepository requires an index source with Match and Fetch",
        );
    }

    if (!source.target || !source.build)
    {
        throw new TypeError(
            "CjsToolSofRepository requires an exact target/build identity",
        );
    }
}

function RequireSof(sof)
{
    if (!(sof instanceof EveSOF))
    {
        throw new TypeError("CjsToolSofRepository requires an EveSOF");
    }
}

function RequireDna(value)
{
    const dna = String(value ?? "").trim();

    if (!dna)
    {
        throw new TypeError("SOF DNA must be a non-empty string");
    }

    return dna;
}

function CreateSourceKey(source)
{
    return [
        source.target,
        source.build,
    ].join("\0");
}

function RetainNewest(cache, limit)
{
    while (cache.size > limit)
    {
        cache.delete(cache.keys().next().value);
    }
}
