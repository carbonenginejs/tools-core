import { CJS_TOOL_SDE_CLIENT_SOURCES } from "./defaultClientSdeSources.js";
import { CJS_TOOL_SDE_TABLE_PROJECTIONS } from "./tableProjections.js";
import { ProjectGraphicMaterialSets } from "./projectGraphicMaterialSets.js";
import { ProjectGraphics } from "./projectGraphics.js";
import { ProjectTypes } from "./projectTypes.js";
import { BuildTypeExtras } from "./buildTypeExtras.js";

/**
 * Built-in client-generated SDE profiles.
 *
 * The records are intentionally separate even while their current mappings
 * match. A target can change one reader or projection without changing the
 * other, and sharing provider metadata never merges their output identities.
 * The runtime publishes no per-table FSD readers for these client tables, so
 * the built-in profiles register readerless and only their builds fail.
 */
export const DefaultSdeBuildProfileData = CreateDefaultSdeBuildProfileData(null);

/**
 * Builds the client-generated profiles from a runtime FSD schema module.
 *
 * @param {object|null} R A module holding the per-table FSD reader classes
 *   (`CjsFsd64SchemaTypes` ...), or null: the profiles then register without
 *   readers.
 * @returns {ReadonlyArray<object>} Serenity and Infinity profile data.
 */
export function CreateDefaultSdeBuildProfileData(R)
{
    return Object.freeze([
        CreateClientProfile("serenity", R),
        CreateClientProfile("infinity", R),
    ]);
}

function CreateClientProfile(target, R)
{
    return Object.freeze({
        target,
        game: "Eve",
        provider: "netease",
        sources: Object.freeze(CJS_TOOL_SDE_CLIENT_SOURCES.map(source => Object.freeze({ ...source }))),
        readers: R === null ? Object.freeze({}) : CreateFsdReaders(R),
        projections: Object.freeze({ ...CJS_TOOL_SDE_TABLE_PROJECTIONS }),
        projectors: Object.freeze({
            types: (records, context) => ProjectTypes(
                records,
                context.localization,
                { language: context.language },
            ),
            graphics: records => ProjectGraphics(records),
            graphicMaterialSets: records => ProjectGraphicMaterialSets(records),
        }),
        derivations: Object.freeze([
            Object.freeze({
                name: "typeExtras",
                Build: context => context.decoded?.types && context.localization
                    ? BuildTypeExtras(
                        context.decoded.types,
                        context.localization,
                        { language: context.language ?? "en" },
                    )
                    : null,
            }),
        ]),
    });
}

function CreateFsdReaders(R)
{
    return Object.freeze({
        types: new R.CjsFsd64SchemaTypes(),
        graphics: new R.CjsFsd64SchemaGraphicIds(),
        graphicMaterialSets: new R.CjsFsd64SchemaGraphicMaterialSets(),
        categories: new R.CjsFsd64SchemaCategories(),
        groups: new R.CjsFsd64SchemaGroups(),
        marketGroups: new R.CjsFsd64SchemaMarketGroups(),
        metaGroups: new R.CjsFsd64SchemaMetaGroups(),
        typeDogma: new R.CjsFsd64SchemaTypeDogma(),
        dogmaAttributes: new R.CjsFsd64SchemaDogmaAttributes(),
        dogmaEffects: new R.CjsFsd64SchemaDogmaEffects(),
        typeMaterials: new R.CjsFsd64SchemaTypeMaterials(),
        typeLists: new R.CjsFsd64SchemaTypeLists(),
        icons: new R.CjsFsd64SchemaIcons(),
        compressibleTypes: new R.CjsFsd64SchemaCompressibleTypes(),
        controlTowerResources: new R.CjsFsd64SchemaControlTowerResources(),
        skinrComponents: new R.CjsFsd64SchemaSkinrComponents(),
        skinrComponentCategories: new R.CjsFsd64SchemaSkinrComponentCategories(),
        skinrComponentPointValues: new R.CjsFsd64SchemaSkinrComponentPointValues(),
        skinrComponentRarities: new R.CjsFsd64SchemaSkinrComponentRarities(),
        skinrSlotCategories: new R.CjsFsd64SchemaSkinrSlotCategories(),
        skinrSlotConfigurations: new R.CjsFsd64SchemaSkinrSlotConfigurations(),
        skinrSlotNames: new R.CjsFsd64SchemaSkinrSlotNames(),
        skinrSlots: new R.CjsFsd64SchemaSkinrSlots(),
        skinrTierThresholds: new R.CjsFsd64SchemaSkinrTierThresholds(),
        ancestries: new R.CjsFsd64SchemaAncestries(),
        bloodlines: new R.CjsFsd64SchemaBloodlines(),
        races: new R.CjsFsd64SchemaRaces(),
        factions: new R.CjsFsd64SchemaFactions(),
        stationServices: new R.CjsFsd64SchemaStationServices(),
        stationOperations: new R.CjsFsd64SchemaStationOperations(),
        corporationActivities: new R.CjsFsd64SchemaCorporationActivities(),
        corporationRoles: new R.CjsFsd64SchemaCorporationRoles(),
        corporationRoleGroups: new R.CjsFsd64SchemaCorporationRoleGroups(),
        npcCorporationDivisions: new R.CjsFsd64SchemaNpcCorporationDivisions(),
        npcCorporations: new R.CjsFsd64SchemaNpcCorporations(),
        dogmaUnits: new R.CjsFsd64SchemaDogmaUnits(),
        dogmaAttributeCategories: new R.CjsFsd64SchemaDogmaAttributeCategories(),
        dynamicItemAttributes: new R.CjsFsd64SchemaDynamicItemAttributes(),
        contrabandTypes: new R.CjsFsd64SchemaContrabandTypes(),
        expertSystems: new R.CjsFsd64SchemaExpertSystems(),
        skillPlans: new R.CjsFsd64SchemaSkillPlans(),
        agentTypes: new R.CjsFsd64SchemaAgentTypes(),
        agentsInSpace: new R.CjsFsd64SchemaAgentsInSpace(),
        schools: new R.CjsFsd64SchemaSchools(),
        schoolMap: new R.CjsFsd64SchemaSchoolMap(),
        epicArcs: new R.CjsFsd64SchemaEpicArcs(),
    });
}
