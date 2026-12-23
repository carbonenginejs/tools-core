/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * The join `CjsToolSde.Resolve` answers for one type, graphic or skin. IDs are
 * strings.
 *
 * @typedef {object} CjsToolSdeJoin
 * @property {string|null} typeID The type, or null when the selection resolves to none.
 * @property {string} graphicID The graphic the DNA is built from.
 * @property {string|null} skinID The skin, or null for a bare hull.
 * @property {string|null} skinMaterialID The skin's material, or null for a bare hull.
 * @property {string|null} materialSetID The skin material's material set, or null for a bare hull.
 * @property {string|null} graphicMaterialSetID The graphic material set the skin DNA is built from, or
 *   null for a bare hull.
 * @property {string|null} typeName The type's name, English when the record carries it, or null.
 * @property {string} dna The lower-case SOF DNA.
 * @property {string|null} [skinName] The skin's name; present for a skin only.
 * @property {string|null} [materialSetName] The material set's name; present for a skin only.
 */

/**
 * Thin in-memory join layer for prepared EVE SDE identity tables.
 */
export class CjsToolSde
{

    #types = null;

    #graphics = null;

    #groups = null;

    #skins = null;

    #skinMaterials = null;

    #skinLicenses = null;

    /** The type IDs the licences give each skin, by skin ID. */
    #licensedTypeIDs = null;

    #materialSets = null;

    #graphicMaterialSets = null;

    #typesByName = null;

    #skinsByName = null;

    /**
     * Creates indexes over caller-supplied, already-decoded SDE tables.
     *
     * Each table may be a Map, an array of records, or an object keyed by
     * record ID; a record wrapped as `{ payload }` is unwrapped. Record IDs are
     * held as strings. A missing table is treated as empty.
     *
     * @param {object} [data={}] The decoded tables: `types`, `graphics`, `skins`,
     *   `skinMaterials`, `skinLicenses`, `materialSets`, `graphicMaterialSets` and
     *   `groups`, the shape `CjsToolSdeDatabase.LoadTables` returns.
     * @param {number|string|null} [data.build] The exact build the tables came from.
     * @throws {TypeError} When the build is not a non-negative integer, a table is
     *   not a Map, array or object, or a record is not an object or has no ID.
     */
    constructor(data = {})
    {
        this.build = NormalizeOptionalBuild(data.build);
        this.#types = ToRecordMap(data.types);
        this.#graphics = ToRecordMap(data.graphics);
        this.#skins = ToRecordMap(data.skins);
        this.#skinMaterials = ToRecordMap(data.skinMaterials);
        this.#skinLicenses = ToRecordMap(data.skinLicenses);
        this.#licensedTypeIDs = IndexLicensedTypes(this.#skinLicenses);
        this.#materialSets = ToRecordMap(data.materialSets);
        this.#graphicMaterialSets = ToRecordMap(data.graphicMaterialSets);
        this.#groups = ToRecordMap(data.groups);
        this.#typesByName = IndexTypeNames(this.#types);
        this.#skinsByName = IndexSkinNames(this.#skins);
    }

    /**
     * Returns one type record or null.
     *
     * @param {number|string} typeID The type ID.
     * @returns {Object<string, JsonValue>|null} The frozen type record.
     * @throws {TypeError} When the ID is empty.
     */
    GetType(typeID)
    {
        return this.#types.get(NormalizeId(typeID)) ?? null;
    }

    /**
     * Returns one group record or null. Absent when the source omits groups.
     *
     * @param {number|string|null|undefined} groupID The group ID; null or
     *   undefined answers null.
     * @returns {Object<string, JsonValue>|null} The frozen group record.
     * @throws {TypeError} When the ID is an empty string.
     */
    GetGroup(groupID)
    {
        return groupID == null ? null : this.#groups.get(NormalizeId(groupID)) ?? null;
    }

    /**
     * Returns one graphic record or null.
     *
     * @param {number|string} graphicID The graphic ID.
     * @returns {Object<string, JsonValue>|null} The frozen graphic record.
     * @throws {TypeError} When the ID is empty.
     */
    GetGraphic(graphicID)
    {
        return this.#graphics.get(NormalizeId(graphicID)) ?? null;
    }

    /**
     * Returns one skin record or null.
     *
     * @param {number|string} skinID The skin ID.
     * @returns {Object<string, JsonValue>|null} The frozen skin record.
     * @throws {TypeError} When the ID is empty.
     */
    GetSkin(skinID)
    {
        return this.#skins.get(NormalizeId(skinID)) ?? null;
    }

    /**
     * Returns the GraphicID referenced by one TypeID.
     *
     * @param {number|string} typeID The type ID.
     * @returns {string} The type's graphic ID.
     * @throws {Error} When the type does not exist (code `CJS_SDE_NOT_FOUND`) or
     *   names no graphic.
     */
    GetGraphicID(typeID)
    {
        const type = RequireExisting(this.GetType(typeID), `type ${typeID}`);

        return RequireForeignId(type, [ "graphicID", "graphicId" ], `type ${typeID}`);
    }

    /**
     * Returns every TypeID explicitly associated with one SkinID.
     *
     * The skin record's own type list and the types its licences name, merged.
     *
     * @param {number|string} skinID The skin ID.
     * @returns {Array<string>} Frozen, de-duplicated type IDs in numeric order.
     * @throws {Error} When the skin does not exist (code `CJS_SDE_NOT_FOUND`).
     */
    GetSkinTypeIDs(skinID)
    {
        const normalizedSkinID = NormalizeId(skinID);
        const skin = RequireExisting(this.GetSkin(normalizedSkinID), `skin ${normalizedSkinID}`);
        const result = new Set(ParseIds(GetFirst(
            skin,
            "types",
            "typeIDs",
            "typeIds",
            "typeID",
            "typeId"
        )));

        for (const typeID of this.#licensedTypeIDs.get(normalizedSkinID) ?? []) result.add(typeID);

        return Object.freeze([ ...result ].sort(CompareIds));
    }

    /**
     * Returns every type sharing one graphic ID in deterministic ID order.
     *
     * @param {number|string} graphicID The graphic ID.
     * @returns {Array<Object<string, JsonValue>>} Frozen list of the frozen type records.
     * @throws {TypeError} When the ID is empty.
     */
    GetTypesForGraphic(graphicID)
    {
        const expected = NormalizeId(graphicID);

        return Object.freeze([ ...this.#types.values() ]
            .filter(record => NormalizeOptionalId(GetFirst(record, "graphicID", "graphicId")) === expected)
            .sort(CompareRecordId));
    }

    /**
     * Every skin record, in insertion order.
     *
     * For a caller that has to visit all of them once — the DNA reverse index —
     * rather than ask about one. Exposed as an iterator so the whole table is
     * not copied to be walked.
     *
     * @returns {Generator<Object<string, JsonValue>>} Each frozen skin record.
     */
    * Skins()
    {
        yield* this.#skins.values();
    }

    /**
     * Every skin licence record, for the same reason.
     *
     * @returns {Generator<Object<string, JsonValue>>} Each frozen skin licence record.
     */
    * SkinLicenses()
    {
        yield* this.#skinLicenses.values();
    }

    /**
     * Every graphic record, for the same reason.
     *
     * @returns {Generator<Object<string, JsonValue>>} Each frozen graphic record.
     */
    * Graphics()
    {
        yield* this.#graphics.values();
    }

    /**
     * Every type record, for the same reason.
     *
     * @returns {Generator<Object<string, JsonValue>>} Each frozen type record.
     */
    * Types()
    {
        yield* this.#types.values();
    }

    /**
     * Resolves an exact case-insensitive type name, rejecting ambiguity.
     *
     * @param {string|object} name The type name, or a dictionary of names by
     *   language (English is used).
     * @returns {Object<string, JsonValue>|null} The frozen type record, or null when no type has the name.
     * @throws {Error} When more than one type has the name.
     * @throws {TypeError} When the name is empty.
     */
    GetTypeByName(name)
    {
        const normalized = NormalizeName(name);
        const matches = this.#typesByName.get(normalized) ?? [];

        if (matches.length > 1)
        {
            throw new Error(`SDE type name "${name}" is ambiguous`);
        }

        return matches[0] ?? null;
    }

    /**
     * Returns every exact case-insensitive type or skin name candidate.
     *
     * A skin contributes one candidate per type it applies to, or one with a
     * null type when it applies to none.
     *
     * @param {string|object} name The name, or a dictionary of names by language.
     * @returns {Array<{kind: string, typeID: string|null, skinID: string|null}>} Frozen
     *   candidates, ordered by kind (skins before types), then type ID, then skin ID.
     * @throws {TypeError} When the name is empty.
     */
    LookupName(name)
    {
        const normalized = NormalizeName(name);

        return BuildNameCandidates(
            this.#typesByName.get(normalized) ?? [],
            this.#skinsByName.get(normalized) ?? [],
            this
        );
    }

    /**
     * Returns punctuation- and spacing-normalized name candidates.
     *
     * Names match when they agree after lower-casing, NFKC normalization and
     * reducing every run of non-letters and non-digits to one space.
     *
     * @param {string|object} name The name, or a dictionary of names by language.
     * @returns {Array<{kind: string, typeID: string|null, skinID: string|null}>} Frozen
     *   candidates, ordered by kind (skins before types), then type ID, then skin ID.
     * @throws {TypeError} When the name is empty.
     */
    SearchName(name)
    {
        const normalized = NormalizeSearchName(name);

        return BuildNameCandidates(
            CollectSearchMatches(this.#typesByName, normalized),
            CollectSearchMatches(this.#skinsByName, normalized),
            this
        );
    }

    /**
     * Resolves one exact name to a unique TypeID or TypeID+SkinID identity.
     *
     * @param {string|object} name The name, or a dictionary of names by language.
     * @returns {{kind: string, typeID: string|null, skinID: string|null}} The only candidate.
     * @throws {Error} When no candidate exists (code `CJS_SDE_NOT_FOUND`) or more
     *   than one does (code `CJS_SDE_AMBIGUOUS`).
     */
    ResolveName(name)
    {
        return ResolveNameCandidates(this.LookupName(name), name);
    }

    /**
     * Resolves one punctuation-normalized name to a unique identity.
     *
     * @param {string|object} name The name, or a dictionary of names by language.
     * @returns {{kind: string, typeID: string|null, skinID: string|null}} The only candidate.
     * @throws {Error} When no candidate exists (code `CJS_SDE_NOT_FOUND`) or more
     *   than one does (code `CJS_SDE_AMBIGUOUS`).
     */
    ResolveSearchName(name)
    {
        return ResolveNameCandidates(this.SearchName(name), name);
    }

    /**
     * Resolves a TypeID to its graphic and base SOF DNA.
     *
     * @param {number|string} typeID The type ID.
     * @returns {CjsToolSdeJoin} The frozen join `Resolve` returns.
     * @throws {Error} As `Resolve` does.
     */
    ResolveType(typeID)
    {
        return this.Resolve({ typeID });
    }

    /**
     * Resolves a GraphicID directly to base SOF DNA.
     *
     * @param {number|string} graphicID The graphic ID.
     * @returns {CjsToolSdeJoin} The frozen join `Resolve` returns.
     * @throws {Error} As `Resolve` does.
     */
    ResolveGraphic(graphicID)
    {
        return this.Resolve({ graphicID });
    }

    /**
     * Resolves a SkinID, with an optional TypeID when the skin is ambiguous.
     *
     * @param {number|string} skinID The skin ID.
     * @param {number|string|null} [typeID=null] The type the skin is applied to.
     * @returns {CjsToolSdeJoin} The frozen join `Resolve` returns.
     * @throws {Error} As `Resolve` does.
     */
    ResolveSkin(skinID, typeID = null)
    {
        return this.Resolve({ skinID, typeID });
    }

    /**
     * Resolves a TypeID directly to base SOF DNA.
     *
     * @param {number|string} typeID The type ID.
     * @returns {string} The lower-case SOF DNA.
     * @throws {Error} As `Resolve` does.
     */
    ResolveTypeDna(typeID)
    {
        return this.ResolveType(typeID).dna;
    }

    /**
     * Resolves a GraphicID directly to base SOF DNA.
     *
     * @param {number|string} graphicID The graphic ID.
     * @returns {string} The lower-case SOF DNA.
     * @throws {Error} As `Resolve` does.
     */
    ResolveGraphicDna(graphicID)
    {
        return this.ResolveGraphic(graphicID).dna;
    }

    /**
     * Resolves a SkinID directly to SOF DNA when its type identity is unique.
     *
     * @param {number|string} skinID The skin ID.
     * @param {number|string|null} [typeID=null] The type the skin is applied to.
     * @returns {string} The lower-case SOF DNA with the skin's clauses.
     * @throws {Error} As `Resolve` does.
     */
    ResolveSkinDna(skinID, typeID = null)
    {
        return this.ResolveSkin(skinID, typeID).dna;
    }

    /**
     * Resolves a type/graphic/skin selection and returns its complete join.
     *
     * A number or bigint is a type ID and a string is a name; an object names
     * `typeID`, `graphicID` or `skinID`, or failing those `name`, `typeName` or
     * `skinName`. A skin with no graphic of its own takes the graphic its types
     * share.
     *
     * @param {object|string|number|bigint} [selection={}] What to resolve.
     * @returns {CjsToolSdeJoin} The frozen join: `typeID`, `graphicID`, `skinID`,
     *   `skinMaterialID`, `materialSetID`, `graphicMaterialSetID`, `typeName`
     *   and `dna`, plus `skinName` and `materialSetName` for a skin. IDs are strings.
     * @throws {Error} When a named record does not exist (code
     *   `CJS_SDE_NOT_FOUND`), a name is ambiguous, the selection resolves to no
     *   single graphic, the graphic carries no SOF DNA, or the skin does not
     *   apply to the type.
     * @throws {TypeError} When the selection is not an object, name or type ID.
     */
    Resolve(selection = {})
    {
        const normalized = ExpandNameSelection(selection, this);
        const skinID = NormalizeOptionalId(normalized.skinID);
        let type = ResolveType(normalized, this);
        let typeID = type ? RecordId(type) : null;
        let graphicID = NormalizeOptionalId(
            normalized.graphicID
            ?? GetFirst(type, "graphicID", "graphicId")
        );

        if (skinID && !graphicID)
        {
            const skinTypeIDs = this.GetSkinTypeIDs(skinID);

            if (!skinTypeIDs.length)
            {
                throw new Error(`Skin ${skinID} does not resolve to a TypeID`);
            }

            const graphicIDs = [ ...new Set(skinTypeIDs.map(id => this.GetGraphicID(id))) ];

            if (graphicIDs.length !== 1)
            {
                throw new Error(
                    `Skin ${skinID} resolves to multiple GraphicIDs; provide a TypeID`
                );
            }

            graphicID = graphicIDs[0];

            if (skinTypeIDs.length === 1)
            {
                typeID = skinTypeIDs[0];
                type = this.GetType(typeID);
            }
        }

        if (!graphicID)
        {
            throw new Error("SDE selection does not resolve to a graphicID");
        }

        const graphic = RequireRecord(this.#graphics, graphicID, "graphic");
        const baseDna = BuildBaseDna(graphic);

        if (!baseDna) throw new Error("Graphic record does not include enough SOF data to build DNA");

        if (!skinID)
        {
            return Object.freeze({
                typeID,
                graphicID,
                skinID: null,
                skinMaterialID: null,
                materialSetID: null,
                graphicMaterialSetID: null,
                typeName: NormalizeOptionalText(GetFirst(type, "name", "typeName")),
                dna: baseDna
            });
        }

        const skin = RequireRecord(this.#skins, skinID, "skin");

        ValidateSkinType(this.GetSkinTypeIDs(skinID), skinID, typeID);

        const skinMaterialID = RequireForeignId(
            skin,
            [ "skinMaterialID", "skinMaterialId" ],
            `skin ${skinID}`
        );
        const skinMaterial = RequireRecord(
            this.#skinMaterials,
            skinMaterialID,
            "skin material"
        );
        const materialSetID = RequireForeignId(
            skinMaterial,
            [ "materialSetID", "materialSetId" ],
            `skin material ${skinMaterialID}`
        );
        const graphicMaterialSetID = NormalizeOptionalId(
            GetFirst(skinMaterial, "graphicMaterialSetID", "graphicMaterialSetId")
        ) ?? materialSetID;
        const materialSet = this.#materialSets.get(materialSetID) ?? null;
        const graphicMaterialSet = RequireRecord(
            this.#graphicMaterialSets,
            graphicMaterialSetID,
            "graphic material set"
        );
        const skinName = NormalizeOptionalText(
            GetFirst(skin, "internalName", "name", "skinName")
        );
        const dna = BuildSkinDna(baseDna, graphicMaterialSet);

        return Object.freeze({
            typeID,
            graphicID,
            skinID,
            skinMaterialID,
            materialSetID,
            graphicMaterialSetID,
            typeName: NormalizeOptionalText(GetFirst(type, "name", "typeName")),
            skinName,
            materialSetName: NormalizeOptionalText(
                GetFirst(materialSet, "name", "materialSetName")
                ?? GetFirst(graphicMaterialSet, "description", "name")
            ),
            dna
        });
    }

    /**
     * Resolves a type/graphic/skin selection directly to SOF DNA.
     *
     * @param {object|string|number|bigint} [selection={}] What to resolve; see `Resolve`.
     * @returns {string} The lower-case SOF DNA.
     * @throws {Error} As `Resolve` does.
     */
    ResolveDna(selection = {})
    {
        return this.Resolve(selection).dna;
    }

}

function ExpandNameSelection(selection, sde)
{
    if (typeof selection === "number" || typeof selection === "bigint")
    {
        return { typeID: selection };
    }

    if (typeof selection === "string")
    {
        return sde.ResolveName(selection);
    }

    if (!selection || typeof selection !== "object" || Array.isArray(selection))
    {
        throw new TypeError("SDE selection must be an identity object, name, or TypeID");
    }

    const hasIdentity = [
        selection.typeID,
        selection.graphicID,
        selection.skinID
    ].some(value => NormalizeOptionalId(value));

    if (hasIdentity)
    {
        return selection;
    }

    const name = selection.name ?? selection.typeName ?? selection.skinName;

    if (name === undefined || name === null || !String(name).trim())
    {
        return selection;
    }

    return { ...selection, ...sde.ResolveName(name), name: undefined };
}

function BuildNameCandidates(types, skins, sde)
{
    const candidates = [];

    for (const type of types)
    {
        candidates.push(Object.freeze({
            kind: "type",
            typeID: RecordId(type),
            skinID: null
        }));
    }

    for (const skin of skins)
    {
        const skinID = RecordId(skin);
        const typeIDs = sde.GetSkinTypeIDs(skinID);

        if (!typeIDs.length)
        {
            candidates.push(Object.freeze({ kind: "skin", typeID: null, skinID }));
        }

        for (const typeID of typeIDs)
        {
            candidates.push(Object.freeze({ kind: "skin", typeID, skinID }));
        }
    }

    return Object.freeze(candidates.sort(CompareNameCandidates));
}

function CollectSearchMatches(index, normalized)
{
    const matches = new Map();

    for (const [ name, records ] of index)
    {
        if (NormalizeSearchName(name) !== normalized)
        {
            continue;
        }

        for (const record of records)
        {
            matches.set(RecordId(record), record);
        }
    }

    return [ ...matches.values() ].sort(CompareRecordId);
}

function ResolveNameCandidates(candidates, name)
{
    if (!candidates.length)
    {
        throw SelectionError(`SDE name "${name}" not found`, "CJS_SDE_NOT_FOUND");
    }

    if (candidates.length > 1)
    {
        throw SelectionError(
            `SDE name "${name}" is ambiguous (${candidates.length} identities)`,
            "CJS_SDE_AMBIGUOUS"
        );
    }

    return candidates[0];
}

function ResolveType(selection, sde)
{
    const typeID = NormalizeOptionalId(selection.typeID);

    if (typeID)
    {
        return RequireExisting(sde.GetType(typeID), `type ${typeID}`);
    }

    const name = selection.name ?? selection.typeName;

    if (name !== undefined && name !== null && String(name).trim())
    {
        return RequireExisting(sde.GetTypeByName(name), `type name "${name}"`);
    }

    return null;
}

/**
 * A DNA is `hull:faction:race`, and a resource path is not one.
 *
 * The test used to be `includes(":")`, which every `res:/...` path passes - so
 * a graphic carrying a `graphicFile` resolved to that file instead of to its
 * own hull. Measured at build 3503375: 8 graphics carry both a file and a
 * complete hull/faction/race, covering 10 types, and the Jita Trade Hub is one
 * of them. Its consumer then handed the path to the engine as a DNA, which
 * built the `EveSOFDataHull` the file actually holds and put that data object
 * in the scene.
 *
 * Three parts at least, and no scheme in front. `BuildSkinDna` already refuses
 * anything shorter, so this is the same rule read one step earlier.
 */
function IsDna(value)
{
    const text = String(value ?? "");

    if (/^[a-z0-9]+:\//iu.test(text)) return false;

    return text.split(":").filter(part => part.trim()).length >= 3;
}

/**
 * Shared graphic-to-DNA join; resource-only graphics have no SOF DNA.
 *
 * A DNA the graphic stores directly wins; otherwise the DNA is built from its
 * SOF hull, faction and race names.
 *
 * @param {Object<string, JsonValue>|null|undefined} graphic The graphic record.
 * @returns {string|null} The lower-case `hull:faction:race` DNA, or null when
 *   the graphic does not carry all three.
 */
export function BuildBaseDna(graphic)
{
    // `graphicFile` is NOT in this list. It is a resource path - the file the
    // hull is authored in - and naming it here made it outrank the hull the
    // same record carries. Nothing in the corpus carries any of the spellings
    // below (0 of 6,069 rows at build 3503375); they are kept because a graphic
    // that genuinely stored a DNA should still be honoured, and they now have to
    // look like one.
    const direct = GetFirst(
        graphic,
        "sofDna",
        "sofDNA",
        "sof_dna"
    );

    if (direct && IsDna(direct))
    {
        return String(direct).toLowerCase();
    }

    const hull = GetFirst(graphic, "sofHullName", "sof_hull_name");
    const faction = GetFirst(graphic, "sofFactionName", "sof_faction_name");
    const race = GetFirst(graphic, "sofRaceName", "sof_race_name");

    if (!hull || !faction || !race)
    {
        return null;
    }

    return `${hull}:${faction}:${race}`.toLowerCase();
}

function BuildSkinDna(dna, materialSet)
{
    const parts = String(dna || "").split(":");

    if (parts.length < 3)
    {
        throw new Error(`Invalid SOF DNA format: ${dna}`);
    }

    const commands = ParseDnaCommands(parts.slice(3), dna);
    const hull = parts[0];
    const faction = GetFirst(materialSet, "sofFactionName", "sof_faction_name") ?? parts[1];
    const race = parts[2];
    const mesh = [ 1, 2, 3, 4 ].map(index => NormalizeMaterial(
        GetFirst(materialSet, `material${index}`, `material_${index}`)
    ));
    const pattern = [
        GetFirst(materialSet, "sofPatternName", "sof_pattern_name"),
        GetFirst(
            materialSet,
            "patternMaterial1",
            "pattern_material_1",
            "customMaterial1",
            "custommaterial1"
        ),
        GetFirst(
            materialSet,
            "patternMaterial2",
            "pattern_material_2",
            "customMaterial2",
            "custommaterial2"
        )
    ].map(NormalizeMaterial);
    const insert = NormalizeOptionalText(
        GetFirst(materialSet, "resPathInsert", "res_path_insert")
        ?? commands.RESPATHINSERT?.[0]
    );
    const result = [ `${hull}:${faction}:${race}` ];

    if (mesh.some(value => value !== "none"))
    {
        result.push(`material?${mesh.join(";")}`);
    }

    if (pattern.some(value => value !== "none"))
    {
        result.push(`pattern?${pattern.join(";")}`);
    }

    if (insert)
    {
        result.push(`respathinsert?${insert}`);
    }

    return result.join(":").toLowerCase();
}

function ParseDnaCommands(parts, dna)
{
    const commands = {};

    for (const part of parts)
    {
        const separator = part.indexOf("?");

        if (separator <= 0 || separator === part.length - 1)
        {
            throw new Error(`Invalid SOF DNA format: ${dna}`);
        }

        commands[part.slice(0, separator).toUpperCase()] = part
            .slice(separator + 1)
            .split(";");
    }

    return commands;
}

function ValidateSkinType(allowed, skinID, typeID)
{
    if (typeID && allowed.length && !allowed.includes(typeID))
    {
        throw new Error(`Skin ${skinID} is not available for type ${typeID}`);
    }
}

function ToRecordMap(input)
{
    const result = new Map();

    if (!input)
    {
        return result;
    }

    if (input instanceof Map)
    {
        for (const [ id, value ] of input)
        {
            result.set(NormalizeId(id), NormalizeRecord(id, value));
        }

        return result;
    }

    if (Array.isArray(input))
    {
        for (const value of input)
        {
            const id = RecordId(value);

            result.set(id, NormalizeRecord(id, value));
        }

        return result;
    }

    if (typeof input === "object")
    {
        for (const [ id, value ] of Object.entries(input))
        {
            result.set(NormalizeId(id), NormalizeRecord(id, value));
        }

        return result;
    }

    throw new TypeError("Prepared SDE tables must be maps, arrays, or objects");
}

function NormalizeRecord(id, value)
{
    if (!value || typeof value !== "object" || Array.isArray(value))
    {
        throw new TypeError(`Prepared SDE record ${id} must be an object`);
    }

    const payload = value.payload && typeof value.payload === "object"
        ? value.payload
        : value;

    return Object.freeze({ ...payload, id: NormalizeId(value.id ?? id) });
}

/** Groups the licences' type IDs by skin once, so that asking for every skin does not go through every licence each time. */
function IndexLicensedTypes(licenses)
{
    const result = new Map();

    for (const license of licenses.values())
    {
        const skinID = NormalizeOptionalId(GetFirst(license, "skinID", "skinId"));
        const typeID = NormalizeOptionalId(GetFirst(license, "typeID", "typeId"));

        if (!skinID || !typeID) continue;
        if (!result.has(skinID)) result.set(skinID, []);
        result.get(skinID).push(typeID);
    }

    return result;
}

function IndexTypeNames(types)
{
    const result = new Map();

    for (const record of types.values())
    {
        const name = NormalizeOptionalText(GetFirst(record, "name", "typeName"));

        if (!name)
        {
            continue;
        }

        const key = NormalizeName(name);

        if (!result.has(key))
        {
            result.set(key, []);
        }

        result.get(key).push(record);
    }

    for (const matches of result.values())
    {
        matches.sort(CompareRecordId);
        Object.freeze(matches);
    }

    return result;
}

function IndexSkinNames(skins)
{
    const result = new Map();

    for (const record of skins.values())
    {
        const names = [
            GetFirst(record, "internalName"),
            GetFirst(record, "name", "skinName")
        ].map(NormalizeOptionalText).filter(Boolean);

        for (const name of new Set(names))
        {
            const key = NormalizeName(name);

            if (!result.has(key))
            {
                result.set(key, []);
            }

            result.get(key).push(record);
        }
    }

    for (const matches of result.values())
    {
        matches.sort(CompareRecordId);
        Object.freeze(matches);
    }

    return result;
}

function GetFirst(record, ...names)
{
    if (!record)
    {
        return undefined;
    }

    for (const name of names)
    {
        if (record[name] !== undefined)
        {
            return record[name];
        }
    }

    return undefined;
}

function RequireForeignId(record, fields, label)
{
    const value = NormalizeOptionalId(GetFirst(record, ...fields));

    if (!value)
    {
        throw new Error(`${label} does not define ${fields[0]}`);
    }

    return value;
}

function RequireRecord(records, id, label)
{
    return RequireExisting(records.get(id), `${label} ${id}`);
}

function RequireExisting(value, label)
{
    if (!value)
    {
        throw SelectionError(`${label} not found`, "CJS_SDE_NOT_FOUND");
    }

    return value;
}

/**
 * An error about the caller's selection rather than the service, coded so a
 * route can answer it as the client's mistake: CJS_SDE_NOT_FOUND (404) or
 * CJS_SDE_AMBIGUOUS (409). Uncoded, it would reach the proxy as a 500.
 *
 * @param {string} message The error's message.
 * @param {string} code The selection code, `CJS_SDE_NOT_FOUND` or `CJS_SDE_AMBIGUOUS`.
 * @returns {Error} The error, with `code` set, for the caller to throw.
 */
function SelectionError(message, code)
{
    const error = new Error(message);
    error.code = code;
    return error;
}

function RecordId(record)
{
    return NormalizeId(record?.id ?? record?.typeID ?? record?.typeId);
}

function NormalizeId(value)
{
    const id = String(value ?? "").trim();

    if (!id)
    {
        throw new TypeError("SDE record ID must be non-empty");
    }

    return id;
}

function NormalizeOptionalId(value)
{
    return value === undefined || value === null || String(value).trim() === ""
        ? null
        : NormalizeId(value);
}

function NormalizeOptionalBuild(value)
{
    if (value === undefined || value === null || value === "")
    {
        return null;
    }

    const build = Number(value);

    if (!Number.isSafeInteger(build) || build < 0)
    {
        throw new TypeError(`Invalid SDE build "${value}"`);
    }

    return build;
}

function NormalizeOptionalText(value)
{
    if (value && typeof value === "object" && !Array.isArray(value))
    {
        value = value.en ?? value.enUS ?? value.en_us ?? Object.values(value)[0];
    }

    const text = String(value ?? "").trim();

    return text || null;
}

function NormalizeName(value)
{
    const name = NormalizeOptionalText(value);

    if (!name)
    {
        throw new TypeError("SDE type name must be non-empty");
    }

    return name.toLocaleLowerCase("en-US");
}

function NormalizeSearchName(value)
{
    return NormalizeName(value)
        .normalize("NFKC")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .replace(/\s+/gu, " ");
}

function NormalizeMaterial(value)
{
    return NormalizeOptionalText(value) ?? "none";
}

function ParseIds(value)
{
    if (value === undefined || value === null)
    {
        return [];
    }

    if (Array.isArray(value))
    {
        return value.map(NormalizeId);
    }

    if (value instanceof Set)
    {
        return [ ...value ].map(NormalizeId);
    }

    if (typeof value === "object")
    {
        return Object.keys(value).map(NormalizeId);
    }

    return String(value)
        .split(/[;,\s]+/u)
        .filter(Boolean)
        .map(NormalizeId);
}

function CompareRecordId(left, right)
{
    return String(left.id).localeCompare(String(right.id), "en");
}

function CompareIds(left, right)
{
    return String(left).localeCompare(String(right), "en", { numeric: true });
}

function CompareNameCandidates(left, right)
{
    const kind = left.kind.localeCompare(right.kind, "en");

    if (kind)
    {
        return kind;
    }

    const type = CompareIds(left.typeID ?? "", right.typeID ?? "");

    return type || CompareIds(left.skinID ?? "", right.skinID ?? "");
}
