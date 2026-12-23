import * as utils from "../utils.js";

export const CJS_WEAPON_TABLES = Object.freeze([
    "graphics",
    "groups",
    "marketGroups",
    "typeDogma",
    "types",
]);

const WEAPON_MARKET_GROUP_ID = 10;
const AMMUNITION_MARKET_GROUP_ID = 11;
const WEAPON_BRANCH_IDS = Object.freeze([
    86,   // Hybrid Turrets
    87,   // Projectile Turrets
    88,   // Energy Turrets
    140,  // Missile Launchers
    1014, // Bomb Launchers
    2431, // Precursor Turrets
    2741, // Vorton Projectors
    3726, // Breacher Pod Launchers
]);
const LAUNCHER_BRANCH_IDS = new Set([ 140, 1014, 3726 ]);
const SPECIAL_BRANCH_SLOTS = Object.freeze({
    1014: "bombs",
    2431: "atomics",
    2741: "chains",
});
const CHARGE_SIZE_ATTRIBUTE_ID = 128;
const CHARGE_GROUP_ATTRIBUTE_IDS = Object.freeze([ 604, 605, 606, 609, 610 ]);
const LAUNCHER_GROUP_ATTRIBUTE_IDS = Object.freeze([ 137, 602, 603, 2076, 2077, 2078 ]);
const LAUNCHER_SIZE_RULES = Object.freeze([
    { phrases: [ [ "xl" ], [ "rapid", "torpedo" ] ], size: 4 },
    { phrases: [ [ "rapid", "heavy" ], [ "cruise" ], [ "torpedo" ] ], size: 3 },
    { phrases: [ [ "rapid", "light" ], [ "heavy" ] ], size: 2 },
    { phrases: [ [ "light" ], [ "rocket" ], [ "bomb" ], [ "defender" ] ], size: 1 },
]);
const PROJECTILE_GRAPHIC_PATTERN =
    /^res:([/]dx9[/]model[/]turret[/]launcher[/]).+_missile[.]red$/iu;

/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * A name as the library carries it: a copy of the source's per-language object, the source's text trimmed,
 * or null when there is none.
 *
 * @typedef {Object<string, JsonValue>|string|null} CjsToolWeaponName
 */

/**
 * One weapon type of the library.
 *
 * @typedef {object} CjsToolWeaponRecord
 * @property {number} typeID The type.
 * @property {CjsToolWeaponName} name The type's name.
 * @property {number} groupID The type's inventory group.
 * @property {number} marketGroupID The type's market group, under one of the weapon branches.
 * @property {number} graphicID The type's graphic.
 * @property {string} graphicFile The graphic's `res:/` `.red` file.
 * @property {string} resPath The same file as a lower-case `.black` path.
 * @property {string} [sofFactionName] The graphic's SOF faction, which paints the turret.
 * @property {string} [sofRaceName] The graphic's SOF race.
 * @property {string} kind `launcher` or `turret`.
 * @property {string} slot The Trinity slot collection that accepts it: `launchers`, `turrets`, `xlTurrets`,
 *   `bombs`, `atomics` or `chains`.
 * @property {Array<string>} compatibleSlots Its own slot collection, then `xlTurrets` for a size-4 weapon
 *   that is not already an XL turret.
 * @property {boolean} published Always true; unpublished types are left out.
 * @property {number} [iconID] The type's icon.
 * @property {number} [metaGroupID] The type's meta group.
 * @property {number} [metaLevel] The type's meta level.
 * @property {number} [techLevel] The type's tech level.
 * @property {Array<number>} chargeGroupIDs The charge groups its dogma accepts, sorted.
 * @property {number} [chargeSize] The charge size its dogma requires.
 * @property {number} [size] Its size: the charge size, or for a launcher without one, read from its group's
 *   name.
 * @property {Array<number>} ammunitionTypeIDs The ammunition it can fire, sorted.
 */

/**
 * One ammunition type of the library.
 *
 * @typedef {object} CjsToolWeaponAmmunition
 * @property {number} typeID The type.
 * @property {CjsToolWeaponName} name The type's name.
 * @property {number} groupID The type's inventory group, one a weapon charges from.
 * @property {number} [marketGroupID] The type's market group.
 * @property {number} [graphicID] The type's graphic.
 * @property {string} [graphicFile] The graphic's `res:/` `.red` file, when the graphic has one.
 * @property {string} [resPath] The same file as a lower-case `.black` path.
 * @property {string} [graphicRole] `impact` for an impact graphic, otherwise `graphic`.
 * @property {Array<number>} launcherGroupIDs The launcher groups its dogma names, sorted.
 * @property {number} [chargeSize] The charge size its dogma states.
 * @property {Array<number>} weaponTypeIDs The weapons that can fire it, sorted.
 * @property {number} [projectileGraphicID] The launcher projectile graphic in its graphic's folder.
 */

/**
 * One launcher projectile graphic of the library.
 *
 * @typedef {object} CjsToolWeaponProjectile
 * @property {number} graphicID The graphic.
 * @property {string} graphicFile The graphic's `res:/` `.red` file.
 * @property {string} resPath The same file as a lower-case `.black` path.
 * @property {string} graphicRole Always `projectile`.
 * @property {CjsToolWeaponName} name The name of the group most of its ammunition belongs to, or a name made
 *   from its folder, keyed `en`, when that group has none or it has no ammunition.
 * @property {Array<number>} ammunitionTypeIDs The ammunition whose graphic shares its folder, sorted.
 */

/**
 * One inventory group of the library: the SDE group row without its `_key`, with the IDs below.
 *
 * @typedef {object} CjsToolWeaponGroup
 * @property {number} groupID The group.
 * @property {Array<number>} weaponTypeIDs The weapons in it, sorted.
 * @property {Array<number>} ammunitionTypeIDs The ammunition in it, sorted.
 */

/**
 * One type a name in the library can mean.
 *
 * @typedef {object} CjsToolWeaponNameCandidate
 * @property {string} kind What the name names; `weapon` for every candidate the builder writes.
 * @property {number} typeID The type it names.
 */

/**
 * A `carbonenginejs.weaponLibrary` document, as `CjsToolWeaponBuilder.build`
 * returns it (key-sorted).
 *
 * @typedef {object} CjsToolWeaponLibrary
 * @property {string} schema Always `carbonenginejs.weaponLibrary`.
 * @property {number} schemaVersion Always 1.
 * @property {string} sourceTarget Target the tables came from.
 * @property {string} sourceGame Game the tables came from.
 * @property {string} sourceProvider Provider the tables came from.
 * @property {string} sourceBuild Exact build the tables came from.
 * @property {number} weaponMarketGroupID The weapon market group.
 * @property {number} ammunitionMarketGroupID The ammunition market group.
 * @property {Object<string, CjsToolWeaponRecord>} types Weapon records keyed by type ID.
 * @property {Object<string, CjsToolWeaponAmmunition>} ammunition Ammunition records keyed by type ID.
 * @property {Object<string, CjsToolWeaponProjectile>} projectiles Launcher projectile graphics keyed by
 *   graphic ID.
 * @property {Object<string, CjsToolWeaponGroup>} groups Groups holding weapons or ammunition, keyed
 *   by group ID.
 * @property {Object<string, Array<CjsToolWeaponNameCandidate>>} names Name candidates keyed by
 *   lower-case name.
 */

/**
 * Builds the deterministic SDE-backed weapon and ammunition library.
 *
 * Weapon types join to their graphics and resource paths. Ammunition
 * compatibility comes from dogma charge groups, narrowed by charge size when
 * the weapon has one. On EVE, launcher missile projectile graphics join to the
 * ammunition whose impact graphic shares their authored resource folder.
 */
export class CjsToolWeaponBuilder
{

    static schema = "carbonenginejs.weaponLibrary";

    /**
     * Builds one deterministic weapon library from exact-build SDE tables.
     *
     * @param {object} [options={}] Build inputs.
     * @param {object} [options.tables] Loaded SDE tables by name (`graphics`, `groups`, `marketGroups`, `typeDogma`,
     * `types`); the options themselves when absent.
     * @param {string} options.sourceTarget Target the tables come from.
     * @param {string} options.sourceGame Game the tables come from.
     * @param {string} options.sourceProvider Provider the tables come from.
     * @param {string|number} options.sourceBuild Exact numeric build the tables come from.
     * @returns {CjsToolWeaponLibrary} The key-sorted `carbonenginejs.weaponLibrary` document.
     * @throws {TypeError} When a table, a value or the source identity is invalid.
     * @throws {Error} When a weapon has no charge groups or compatible ammunition, a graphic or market group is
     * inconsistent, or a join is missing a record.
     */
    static build(options = {})
    {
        const tables = options.tables ?? options;
        const types = TableMap(tables.types, "types");
        const graphics = TableMap(tables.graphics, "graphics");
        const groups = TableMap(tables.groups, "groups");
        const marketGroups = TableMap(tables.marketGroups, "marketGroups");
        const typeDogma = TableMap(tables.typeDogma, "typeDogma");
        const marketTree = BuildMarketTree(marketGroups);
        const weaponMarketGroupIDs = DescendantIDs(marketTree, WEAPON_BRANCH_IDS);
        const weaponTypes = {};
        const weaponBranches = {};

        for (const branchID of WEAPON_BRANCH_IDS)
        {
            for (const marketGroupID of DescendantIDs(marketTree, [ branchID ]))
            {
                weaponBranches[marketGroupID] = branchID;
            }
        }

        for (const [ typeID, type ] of types)
        {
            if (type.published !== true
                || !weaponMarketGroupIDs.has(NormalizeOptionalId(type.marketGroupID)))
            {
                continue;
            }

            const dogma = DogmaAttributes(typeDogma.get(typeID));
            const chargeGroupIDs = AttributeIds(dogma, CHARGE_GROUP_ATTRIBUTE_IDS);

            if (!chargeGroupIDs.length)
            {
                throw new Error(`Renderable weapon type ${typeID} has no charge groups`);
            }

            const graphicID = NormalizeId(type.graphicID, `weapon type ${typeID} graphic`);
            const graphic = RequireMapRecord(graphics, graphicID, "Weapon graphic");
            const graphicFile = NormalizeGraphicFile(
                graphic.graphicFile,
                `weapon graphic ${graphicID}`,
            );
            const marketGroupID = NormalizeId(
                type.marketGroupID,
                `weapon type ${typeID} market group`,
            );
            const branchID = weaponBranches[marketGroupID];
            const kind = LAUNCHER_BRANCH_IDS.has(branchID) ? "launcher" : "turret";
            const chargeSize = NormalizeOptionalId(dogma.get(CHARGE_SIZE_ATTRIBUTE_ID));
            const groupID = NormalizeId(type.groupID, `weapon type ${typeID} group`);
            const size = WeaponSize(chargeSize, kind, groups.get(groupID));
            const slot = WeaponSlot(branchID, kind, chargeSize);

            weaponTypes[typeID] = {
                typeID,
                name: NormalizeName(type.name ?? type.typeName),
                groupID,
                ...(marketGroupID === null ? {} : { marketGroupID }),
                graphicID,
                graphicFile,
                resPath: ToBlackPath(graphicFile),
                // The graphic's own SOF faction: what Carbon's
                // EveSOF::SetupTurretMaterialFromFaction paints the turret with.
                ...OptionalTextField("sofFactionName", graphic.sofFactionName),
                ...OptionalTextField("sofRaceName", graphic.sofRaceName),
                kind,
                slot,
                compatibleSlots: WeaponCompatibleSlots(slot, size),
                published: true,
                ...OptionalIdField("iconID", type.iconID),
                ...OptionalIdField("metaGroupID", type.metaGroupID),
                ...OptionalNumberField("metaLevel", type.metaLevel),
                ...OptionalNumberField("techLevel", type.techLevel),
                chargeGroupIDs,
                ...(chargeSize === null ? {} : { chargeSize }),
                ...(size === null ? {} : { size }),
                ammunitionTypeIDs: [],
            };
        }

        const ammunitionGroupIDs = new Set(
            Object.values(weaponTypes).flatMap(type => type.chargeGroupIDs),
        );
        const ammunition = {};

        for (const [ typeID, type ] of types)
        {
            if (type.published !== true
                || !ammunitionGroupIDs.has(NormalizeOptionalId(type.groupID)))
            {
                continue;
            }

            const dogma = DogmaAttributes(typeDogma.get(typeID));
            const graphicID = NormalizeOptionalId(type.graphicID);
            const graphic = graphicID === null ? null : graphics.get(graphicID) ?? null;
            const graphicFile = graphic?.graphicFile
                ? NormalizeGraphicFile(graphic.graphicFile, `ammunition graphic ${graphicID}`)
                : null;

            ammunition[typeID] = {
                typeID,
                name: NormalizeName(type.name ?? type.typeName),
                groupID: NormalizeId(type.groupID, `ammunition type ${typeID} group`),
                ...OptionalIdField("marketGroupID", type.marketGroupID),
                ...OptionalIdField("graphicID", graphicID),
                ...(graphicFile ? {
                    graphicFile,
                    resPath: ToBlackPath(graphicFile),
                    graphicRole: GraphicRole(graphicFile),
                } : {}),
                launcherGroupIDs: AttributeIds(dogma, LAUNCHER_GROUP_ATTRIBUTE_IDS),
                ...OptionalChargeSize(dogma),
                weaponTypeIDs: [],
            };
        }

        BuildCompatibility(weaponTypes, ammunition);

        const projectiles = BuildProjectileGraphics(graphics);

        AttachProjectileGraphics(ammunition, projectiles, groups);

        const selectedGroups = BuildGroups(groups, weaponTypes, ammunition);
        const selectedMarketGroups = BuildMarketGroups(
            marketGroups,
            weaponTypes,
        );
        const names = BuildNameIndex(
            weaponTypes,
            selectedGroups,
            selectedMarketGroups,
        );

        return SortValue({
            schema: this.schema,
            schemaVersion: 1,
            ...NormalizeSourceIdentity(options),
            weaponMarketGroupID: WEAPON_MARKET_GROUP_ID,
            ammunitionMarketGroupID: AMMUNITION_MARKET_GROUP_ID,
            types: weaponTypes,
            ammunition,
            projectiles,
            groups: selectedGroups,
            names,
        });
    }

}

function BuildCompatibility(weaponTypes, ammunition)
{
    const ammunitionByGroup = new Map();

    for (const item of Object.values(ammunition))
    {
        const items = ammunitionByGroup.get(item.groupID) ?? [];

        items.push(item);
        ammunitionByGroup.set(item.groupID, items);
    }

    for (const weapon of Object.values(weaponTypes))
    {
        const compatible = new Map();

        for (const groupID of weapon.chargeGroupIDs)
        {
            for (const item of ammunitionByGroup.get(groupID) ?? [])
            {
                if (weapon.chargeSize !== undefined
                    && item.chargeSize !== weapon.chargeSize)
                {
                    continue;
                }

                compatible.set(item.typeID, item);
            }
        }

        weapon.ammunitionTypeIDs = [ ...compatible.keys() ].sort(CompareIds);

        if (!weapon.ammunitionTypeIDs.length)
        {
            throw new Error(`Weapon type ${weapon.typeID} has no compatible ammunition`);
        }

        for (const item of compatible.values())
        {
            item.weaponTypeIDs.push(weapon.typeID);
        }
    }

    for (const item of Object.values(ammunition))
    {
        item.weaponTypeIDs.sort(CompareIds);
    }
}

function BuildProjectileGraphics(graphics)
{
    const projectiles = {};

    for (const [ graphicID, graphic ] of graphics)
    {
        if (!PROJECTILE_GRAPHIC_PATTERN.test(String(graphic.graphicFile ?? "")))
        {
            continue;
        }

        const graphicFile = NormalizeGraphicFile(
            graphic.graphicFile,
            `projectile graphic ${graphicID}`,
        );

        projectiles[graphicID] = {
            graphicID,
            graphicFile,
            resPath: ToBlackPath(graphicFile),
            graphicRole: "projectile",
            name: ProjectileFallbackName(graphicFile),
            ammunitionTypeIDs: [],
        };
    }

    return projectiles;
}

/**
 * Joins ammunition impact graphics to the projectile in the same authored folder.
 *
 * @throws {Error} When two projectiles share one resource folder.
 */
function AttachProjectileGraphics(ammunition, projectiles, groups)
{
    const projectileByFolder = new Map();
    const groupCounts = new Map();

    for (const projectile of Object.values(projectiles))
    {
        const folder = ResourceFolder(projectile.graphicFile);

        if (projectileByFolder.has(folder))
        {
            throw new Error(`Projectile resource folder is ambiguous: ${folder}`);
        }

        projectileByFolder.set(folder, projectile);
        groupCounts.set(projectile.graphicID, new Map());
    }

    for (const item of Object.values(ammunition))
    {
        if (!item.graphicFile) continue;

        const projectile = projectileByFolder.get(ResourceFolder(item.graphicFile));

        if (!projectile) continue;

        item.projectileGraphicID = projectile.graphicID;
        projectile.ammunitionTypeIDs.push(item.typeID);

        const counts = groupCounts.get(projectile.graphicID);

        counts.set(item.groupID, (counts.get(item.groupID) ?? 0) + 1);
    }

    for (const projectile of Object.values(projectiles))
    {
        projectile.ammunitionTypeIDs.sort(CompareIds);

        const preferred = [ ...groupCounts.get(projectile.graphicID) ]
            .sort(([ leftID, leftCount ], [ rightID, rightCount ]) =>
                rightCount - leftCount || CompareIds(leftID, rightID))[0];
        const name = preferred ? NormalizeName(groups.get(preferred[0])?.name) : null;

        if (name) projectile.name = name;
    }
}

/** Returns the authored resource folder shared by an impact and projectile. */
function ResourceFolder(value)
{
    const normalized = String(value ?? "").replaceAll("\\", "/").toLocaleLowerCase("en-US");
    const index = normalized.lastIndexOf("/");

    return index < 0 ? "" : normalized.slice(0, index + 1);
}

/** Supplies a readable fallback for projectile folders with no current ammunition. */
function ProjectileFallbackName(value)
{
    const folder = ResourceFolder(value).split("/").filter(Boolean).at(-1) ?? "projectile";
    const word = folder.slice(0, 1).toLocaleUpperCase("en-US") + folder.slice(1);

    return { en: `${word} Missile` };
}

function BuildGroups(groups, weaponTypes, ammunition)
{
    const result = {};

    for (const weapon of Object.values(weaponTypes))
    {
        const group = EnsureGroup(result, groups, weapon.groupID);

        group.weaponTypeIDs.push(weapon.typeID);
    }

    for (const item of Object.values(ammunition))
    {
        const group = EnsureGroup(result, groups, item.groupID);

        group.ammunitionTypeIDs.push(item.typeID);
    }

    for (const group of Object.values(result))
    {
        group.weaponTypeIDs.sort(CompareIds);
        group.ammunitionTypeIDs.sort(CompareIds);
    }

    return result;
}

function EnsureGroup(result, groups, groupID)
{
    if (!result[groupID])
    {
        const source = RequireMapRecord(groups, groupID, "Inventory group");
        const { _key, ...record } = source;

        result[groupID] = {
            groupID,
            ...record,
            weaponTypeIDs: [],
            ammunitionTypeIDs: [],
        };
    }

    return result[groupID];
}

function BuildMarketGroups(marketGroups, weaponTypes)
{
    const selected = new Set();

    for (const weapon of Object.values(weaponTypes))
    {
        if (weapon.marketGroupID === undefined) continue;
        AddMarketAncestors(
            selected,
            marketGroups,
            weapon.marketGroupID,
            WEAPON_MARKET_GROUP_ID,
        );
    }

    const result = {};

    for (const marketGroupID of [ ...selected ].sort(CompareIds))
    {
        const source = RequireMapRecord(marketGroups, marketGroupID, "Market group");
        const { _key, ...record } = source;

        result[marketGroupID] = {
            marketGroupID,
            ...record,
            weaponTypeIDs: [],
        };
    }

    for (const weapon of Object.values(weaponTypes))
    {
        if (weapon.marketGroupID === undefined) continue;
        result[weapon.marketGroupID].weaponTypeIDs.push(weapon.typeID);
    }

    for (const group of Object.values(result))
    {
        group.weaponTypeIDs.sort(CompareIds);
    }

    return result;
}

function AddMarketAncestors(selected, marketGroups, value, rootID)
{
    let marketGroupID = NormalizeId(value, "market group");
    const visited = new Set();

    while (!visited.has(marketGroupID))
    {
        visited.add(marketGroupID);
        selected.add(marketGroupID);

        if (marketGroupID === rootID) return;

        const record = RequireMapRecord(marketGroups, marketGroupID, "Market group");
        const parentGroupID = NormalizeOptionalId(record.parentGroupID);

        if (parentGroupID === null) return;

        marketGroupID = parentGroupID;
    }

    throw new Error(`Market group ${value} contains an ancestor cycle`);
}

function BuildNameIndex(weaponTypes, groups, marketGroups)
{
    const names = new Map();

    for (const record of Object.values(weaponTypes))
    {
        const name = LocalizedName(record.name);

        if (!name) continue;

        AddNameCandidate(names, name, "weapon", record.typeID);
    }

    for (const group of Object.values(groups))
    {
        AddOptionNameCandidates(names, group.name, "weapon", group.weaponTypeIDs);
    }

    const children = new Map();

    for (const group of Object.values(marketGroups))
    {
        const parentGroupID = NormalizeOptionalId(group.parentGroupID);

        if (parentGroupID === null || !marketGroups[parentGroupID]) continue;

        const items = children.get(parentGroupID) ?? [];

        items.push(group.marketGroupID);
        children.set(parentGroupID, items);
    }

    const weaponOptions = new Map();
    for (const group of Object.values(marketGroups))
    {
        AddOptionNameCandidates(
            names,
            group.name,
            "weapon",
            CollectMarketOptions(
                group.marketGroupID,
                "weaponTypeIDs",
                marketGroups,
                children,
                weaponOptions,
            ),
        );
    }

    return Object.fromEntries([ ...names.entries() ]
        .sort(([ left ], [ right ]) => CompareText(left, right))
        .map(([ name, candidates ]) => [
            name,
            [ ...candidates.values() ].sort((left, right) =>
                CompareText(left.kind, right.kind) || CompareIds(left.typeID, right.typeID)),
        ]));
}

function CollectMarketOptions(groupID, field, marketGroups, children, cache, pending = new Set())
{
    if (cache.has(groupID)) return cache.get(groupID);

    if (pending.has(groupID))
    {
        throw new Error(`Market group ${groupID} contains a descendant cycle`);
    }

    pending.add(groupID);

    const options = new Set(marketGroups[groupID]?.[field] ?? []);

    for (const childID of children.get(groupID) ?? [])
    {
        for (const typeID of CollectMarketOptions(
            childID,
            field,
            marketGroups,
            children,
            cache,
            pending,
        ))
        {
            options.add(typeID);
        }
    }

    pending.delete(groupID);

    const result = [ ...options ].sort(CompareIds);

    cache.set(groupID, result);

    return result;
}

function AddOptionNameCandidates(names, nameValue, kind, typeIDs)
{
    const name = LocalizedName(nameValue);

    if (!name) return;

    for (const typeID of typeIDs)
    {
        AddNameCandidate(names, name, kind, typeID);
    }
}

function AddNameCandidate(names, name, kind, typeID)
{
    const normalized = name.toLocaleLowerCase("en-US");
    const candidates = names.get(normalized) ?? new Map();

    candidates.set(`${kind}:${typeID}`, { kind, typeID });
    names.set(normalized, candidates);
}

function BuildMarketTree(marketGroups)
{
    const tree = new Map();

    for (const [ marketGroupID, record ] of marketGroups)
    {
        const parentGroupID = NormalizeOptionalId(record.parentGroupID);

        if (parentGroupID === null) continue;

        const children = tree.get(parentGroupID) ?? [];

        children.push(marketGroupID);
        tree.set(parentGroupID, children);
    }

    for (const children of tree.values()) children.sort(CompareIds);

    return tree;
}

function DescendantIDs(tree, roots)
{
    const output = new Set(roots.map(value => NormalizeId(value)));
    const pending = [ ...output ];

    while (pending.length)
    {
        for (const child of tree.get(pending.pop()) ?? [])
        {
            if (output.has(child)) continue;

            output.add(child);
            pending.push(child);
        }
    }

    return output;
}

function DogmaAttributes(record)
{
    const attributes = new Map();

    for (const item of record?.dogmaAttributes ?? [])
    {
        const attributeID = NormalizeId(item?.attributeID, "dogma attribute");

        attributes.set(attributeID, item.value);
    }

    return attributes;
}

function AttributeIds(attributes, attributeIDs)
{
    return [ ...new Set(attributeIDs
        .map(attributeID => NormalizeOptionalId(attributes.get(attributeID)))
        .filter(value => value !== null)) ].sort(CompareIds);
}

function OptionalChargeSize(attributes)
{
    const chargeSize = NormalizeOptionalId(attributes.get(CHARGE_SIZE_ATTRIBUTE_ID));

    return chargeSize === null ? {} : { chargeSize };
}

/** Selects the runtime Trinity slot collection that accepts one weapon. */
function WeaponSlot(branchID, kind, chargeSize)
{
    if (SPECIAL_BRANCH_SLOTS[branchID]) return SPECIAL_BRANCH_SLOTS[branchID];
    if (kind === "launcher") return "launchers";
    if (chargeSize === 4) return "xlTurrets";

    return "turrets";
}

/** Returns the authored weapon size, including launcher groups that omit dogma chargeSize. */
function WeaponSize(chargeSize, kind, group)
{
    if (chargeSize !== null) return chargeSize;
    if (kind !== "launcher") return null;

    const words = new Set(
        String(LocalizedName(group?.name) ?? "")
            .toLowerCase()
            .split(/[^a-z0-9]+/u)
            .filter(Boolean),
    );

    for (const rule of LAUNCHER_SIZE_RULES)
    {
        if (rule.phrases.some(phrase => phrase.every(word => words.has(word))))
        {
            return rule.size;
        }
    }

    return null;
}

/** The natural collection first, plus the shared XL hardpoint when applicable. */
function WeaponCompatibleSlots(slot, size)
{
    return size === 4 && slot !== "xlTurrets"
        ? [ slot, "xlTurrets" ]
        : [ slot ];
}

function GraphicRole(graphicFile)
{
    return /_impact(?:_[^/.]+)?\.red$/iu.test(graphicFile) ? "impact" : "graphic";
}

function NormalizeGraphicFile(value, label)
{
    const graphicFile = String(value ?? "").trim();

    if (!/^res:\/.+\.red$/iu.test(graphicFile))
    {
        throw new Error(`${label} must contain a res:/.red graphicFile: ${value}`);
    }

    return graphicFile;
}

function ToBlackPath(value)
{
    return String(value).replace(/\.red$/iu, ".black").toLowerCase();
}

function NormalizeName(value)
{
    if (value && typeof value === "object" && !Array.isArray(value))
    {
        return { ...value };
    }

    const name = String(value ?? "").trim();

    return name || null;
}

function LocalizedName(value)
{
    if (value && typeof value === "object" && !Array.isArray(value))
    {
        value = value.en ?? value.enUS ?? value.en_us ?? Object.values(value)[0];
    }

    return String(value ?? "").trim() || null;
}

function OptionalIdField(name, value)
{
    const id = NormalizeOptionalId(value);

    return id === null ? {} : { [name]: id };
}

/** Returns one optional non-empty text field without inventing a default. */
function OptionalTextField(name, value)
{
    const text = typeof value === "string" ? value.trim() : "";

    return text ? { [name]: text } : {};
}

/**
 * Returns one optional finite numeric field without inventing a default.
 *
 * @throws {TypeError} When the value is given but is not a finite number.
 */
function OptionalNumberField(name, value)
{
    if (value === undefined || value === null || value === "") return {};

    const number = Number(value);

    if (!Number.isFinite(number))
    {
        throw new TypeError(`${name} must be a finite number: ${value}`);
    }

    return { [name]: number };
}

function NormalizeOptionalId(value)
{
    return value === undefined || value === null || value === ""
        ? null
        : NormalizeId(value);
}

function NormalizeId(value, label = "SDE identity")
{
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id < 0)
    {
        throw new TypeError(`${label} must be a non-negative safe integer: ${value}`);
    }

    return id;
}

function RequireMapRecord(records, id, label)
{
    const record = records.get(id);

    if (!record) throw new Error(`${label} ${id} not found`);

    return record;
}

function TableMap(value, label)
{
    let entries;

    if (value instanceof Map)
    {
        entries = [ ...value.entries() ];
    }
    else if (Array.isArray(value))
    {
        entries = value.map(record => [ record?._key, record ]);
    }
    else if (value && typeof value === "object")
    {
        entries = Object.entries(value);
    }
    else
    {
        throw new TypeError(`${label} must be an object, array, or Map`);
    }

    return new Map(entries.map(([ key, record ]) =>
    {
        if (!record || typeof record !== "object" || Array.isArray(record))
        {
            throw new TypeError(`${label} record ${key} must be an object`);
        }

        return [ NormalizeId(record._key ?? key, `${label} record ID`), record ];
    }).sort(([ left ], [ right ]) => CompareIds(left, right)));
}

function NormalizeSourceIdentity(options)
{
    const sourceTarget = String(options.sourceTarget ?? "").trim().toLowerCase();
    const sourceGame = String(options.sourceGame ?? "").trim();
    const sourceProvider = String(options.sourceProvider ?? "").trim().toLowerCase();
    const sourceBuild = utils.normalizeExactBuild(options.sourceBuild, {
        message: "Weapon library requires an exact numeric source build",
    });

    if (!sourceTarget || !sourceGame || !sourceProvider)
    {
        throw new TypeError("Weapon library requires target, game, and provider identity");
    }

    return { sourceTarget, sourceGame, sourceProvider, sourceBuild };
}

function SortValue(value)
{
    if (Array.isArray(value)) return value.map(SortValue);
    if (!value || typeof value !== "object") return value;

    const output = {};

    for (const key of Object.keys(value).sort(CompareText))
    {
        if (value[key] !== undefined) output[key] = SortValue(value[key]);
    }

    return output;
}

function CompareIds(left, right)
{
    return Number(left) - Number(right) || CompareText(String(left), String(right));
}

function CompareText(left, right)
{
    return left < right ? -1 : left > right ? 1 : 0;
}
