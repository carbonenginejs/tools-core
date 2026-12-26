import assert from "node:assert/strict";
import test from "node:test";

import { blue } from "@carbonenginejs/runtime/blue";
import {
    EveSOF, EveSOFDataFaction, EveSOFDataGeneric, EveSOFDataHull, EveSOFDataHullDecalSet, EveSOFDataMaterial, EveSOFDataParameter,
    EveSOFDataPattern, EveSOFDataRace,
} from "@carbonenginejs/runtime/sof";
import { CjsToolBlueHost } from "../src/indexing/CjsToolBlueHost.js";
import { CjsToolSofCatalog, CjsToolSofRepository, ExpandSofDefaults } from "../src/sof/index.js";

test("opens and reuses one GPU-free exact-build SOF catalog", async () =>
{
    const data = CreateData();
    const matchedPaths = [
        "res:/zeta.dds",
        "res:/dx9/model/spaceobjectfactory/data.black",
        "res:/alpha.dds",
        "res:/alpha.dds",
    ];
    let fetchCount = 0;
    let createCount = 0;
    let valuesCount = 0;
    let receivedFiles = null;
    let prepareDefaultsCount = 0;
    const source = {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: "latest",
        build: "3435006",
        client: "tranquility",
        Match(pattern, options)
        {
            assert.equal(pattern, "res:/**");
            assert.deepEqual(options, { root: "res" });

            return matchedPaths.map(logicalPath => ({ logicalPath }));
        },
        async Fetch()
        {
            throw new Error("SOF reads objects through loadObject, not bytes");
        },
    };
    const repository = new CjsToolSofRepository({
        loadMode: "full",
        async loadObject(from, logicalPath)
        {
            assert.equal(from, source);
            assert.equal(
                logicalPath,
                "res:/dx9/model/spaceobjectfactory/data.black",
            );
            fetchCount++;

            return data;
        },
        async prepareDefaults()
        {
            prepareDefaultsCount++;
        },
        async createSof(options)
        {
            createCount++;
            receivedFiles = options.resFileIndex;
            const sof = (await EveSOF.Create(options));

            const buildValues = (dna, options = {}) =>
            {
                valuesCount++;
                return {
                    _type: "EveShip2",
                    dna,
                    ...(options.populateDefaults
                        ? { display: true, reflectionMode: 3 }
                        : {}),
                };
            };
            sof.BuildValuesFromDNA = async (dna, options) =>
                buildValues(dna, options);

            return sof;
        },
    });
    const [ first, second ] = await Promise.all([
        repository.OpenSource(source),
        repository.OpenSource(source),
    ]);

    assert.equal(first, second);
    assert.equal(fetchCount, 1);
    assert.equal(createCount, 1);
    assert.deepEqual(receivedFiles, [
        "res:/alpha.dds",
        "res:/dx9/model/spaceobjectfactory/data.black",
        "res:/zeta.dds",
    ]);
    assert.deepEqual(first.ListHulls(), [ "ab1_t1", "zz1_t1" ]);
    assert.deepEqual(first.ListFactions(), [ "amarrbase" ]);
    assert.deepEqual(first.ListRaces(), [ "amarr" ]);
    assert.deepEqual(first.ListMaterials(), [ "gold", "silver" ]);
    assert.deepEqual(first.ListLayouts(), [ "antennae" ]);
    assert.deepEqual(first.ListPatterns(), [ "alpha", "stripes" ]);
    assert.deepEqual((await first.ListHullPatterns("AB1_T1")), [ "alpha", "stripes" ]);
    assert.deepEqual((await first.ListHullPatterns("zz1_t1")), []);
    assert.equal((await first.ListHullPatterns("missing")), null);
    // Detail lookups are answered in lazy mode only (docs/reference/http-routes.md); a full catalog has no SOF library.
    await assert.rejects(first.GetHull("AB1_T1"), { message: /only in lazy load mode/, statusCode: 501 });
    await assert.rejects(first.GetMaterial("GOLD"), /only in lazy load mode/);
    assert.equal((await first.GetPatternHull("STRIPES", "AB1_T1")).layerAndProjection.length, 2);
    assert.equal((await first.GetPatternHull("stripes", "missing")), null);
    assert.deepEqual((await first.InspectDna("ab1_t1:amarrbase:amarr")), {
        buildable: true,
        valid: true,
        error: null,
    });

    assert.equal(valuesCount, 0);

    const expanded = await first.BuildExpandedValuesAsync("ab1_t1:amarrbase:amarr");
    assert.deepEqual(expanded, {
        _type: "EveShip2",
        dna: "ab1_t1:amarrbase:amarr",
        display: true,
        reflectionMode: 3,
    });
    assert.equal(valuesCount, 1);
    assert.equal(prepareDefaultsCount, 1);
    assert.equal(first.loadMode, "full");
    assert.equal(first.target, "eve");
    assert.equal(first.build, "3435006");

    const groups = (await first.GetDnaVisibilityGroups("ab1_t1:amarrbase:amarr"));

    assert.deepEqual(groups.declared, [ "primary", "holiday_19" ]);
    assert.deepEqual(groups.visible, [ "primary" ]);
    assert.deepEqual(groups.hidden, [ "police" ]);
    assert.deepEqual(
        groups.sets.map(set => [ set.kind, set.visibilityGroup, set.visible ]),
        [ [ "hullDecalSets", "primary", true ], [ "hullDecalSets", "police", false ] ],
    );
    assert.equal((await first.GetDnaVisibilityGroups("missing:amarrbase:amarr")), null);
});

test("hull pattern lookup resolves mixed-case authored keys without changing the catalog", async () =>
{
    const data = CreateData();
    data.hull[1].name = "Ab1_T1";
    const sof = await EveSOF.Create({ data });
    const catalog = new CjsToolSofCatalog({
        source: { target: "eve", build: "3435006", Match() {}, Fetch() {} },
        sof,
    });

    assert.deepEqual(await catalog.ListHullPatterns(" AB1_t1 "), [ "alpha", "stripes" ]);
    assert.deepEqual(await catalog.ListHullPatternsAsync("ab1_t1"), [ "alpha", "stripes" ]);
    assert.ok(sof.dataMgr.ListHullDataNames().includes("Ab1_T1"));
    assert.equal(sof.dataMgr.ListPatternDataNamesForHull("ab1_t1"), null);
});
test("defaults to generic-first SOF loading and fetches indexed records on demand", async () =>
{
    const basePath = "res:/dx9/model/spaceobjectfactory";
    const genericPath = `${basePath}/generic.black`;
    const hullPath = `${basePath}/hulls/ab1_t1.black`;
    const matchedPaths = [
        "res:/alpha.dds",
        SOF_DATA_PATH_FOR_TEST,
        genericPath,
        hullPath,
    ];
    const records = new Map([
        [genericPath, new EveSOFDataGeneric()],
        [hullPath, {
            name: "ab1_t1",
            buildClass: 0,
            geometryResFilePath: "res:/ab1_t1.gr2",
            opaqueAreas: [],
        }],
    ]);
    const fetched = [];
    let lazySource;
    const source = {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: "latest",
        build: "3435006",
        client: "tranquility",
        Match(pattern, options)
        {
            assert.equal(pattern, "res:/**");
            assert.deepEqual(options, { root: "res" });
            return matchedPaths.map(logicalPath => ({ logicalPath }));
        },
        async Fetch(logicalPath)
        {
            fetched.push(logicalPath);
            return { bytes: records.get(logicalPath) };
        },
    };
    const repository = new CjsToolSofRepository({
        async loadObject(from, logicalPath)
        {
            return (await from.Fetch(logicalPath)).bytes;
        },
        async createSof(options)
        {
            assert.equal(Object.hasOwn(options, "data"), false);
            assert.equal(typeof options.lazyData.source, "function");
            lazySource = options.lazyData.source;

            const sof = (await EveSOF.Create({
                data: {
                    hull: [],
                    faction: [],
                    race: [],
                    material: [],
                    layout: [],
                    pattern: [],
                    generic: new EveSOFDataGeneric(),
                },
            }));
            // Reads each record once and answers it after, as the runtime's library does.
            const held = new Map();
            const library = {
                async FetchHull(name)
                {
                    if (!held.has(name))
                    {
                        const value = await lazySource(`${basePath}/hulls/${name}.black`);
                        sof.dataMgr.UpdateHull(name, value);
                        held.set(name, value);
                    }
                    return held.get(name);
                },
            };

            sof.Initialize = services =>
            {
                assert.equal(services, blue);
                return lazySource(genericPath);
            };
            sof.GetSofLibraryBuilder = () => library;
            return sof;
        },
    });
    const catalog = await repository.OpenSource(source);

    assert.equal(catalog.loadMode, "lazy");
    assert.deepEqual(fetched, [genericPath]);
    assert.deepEqual(catalog.ListHulls(), [ "ab1_t1" ]);
    assert.equal((await catalog.GetHull("ab1_t1")).name, "ab1_t1");
    assert.equal((await catalog.GetHullAsync("AB1_T1")).name, "ab1_t1");
    assert.equal((await catalog.GetHullAsync("ab1_t1")).name, "ab1_t1");
    assert.equal(await catalog.GetHullAsync("missing"), null);
    assert.deepEqual(fetched, [genericPath, hullPath]);
});

test("default lazy loading runs through the installed combined runtime", async () =>
{
    const basePath = "res:/dx9/model/spaceobjectfactory";
    const genericPath = `${basePath}/generic.black`;
    const hullPath = `${basePath}/hulls/ab1_t1.black`;
    const records = new Map([
        [genericPath, new EveSOFDataGeneric()],
        // A real record, as resMan loads one: the library answers its values.
        [hullPath, Object.assign(new EveSOFDataHull(), {
            name: "ab1_t1",
            buildClass: 0,
            geometryResFilePath: "res:/ab1_t1.gr2",
        })],
    ]);
    const fetched = [];
    const source = {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: "latest",
        build: "3435006",
        client: "tranquility",
        Match()
        {
            return [genericPath, hullPath].map(logicalPath => ({ logicalPath }));
        },
        async Fetch(logicalPath)
        {
            fetched.push(logicalPath);
            return { bytes: records.get(logicalPath) };
        },
    };

    const catalog = await new CjsToolSofRepository({
        async loadObject(from, logicalPath)
        {
            return (await from.Fetch(logicalPath)).bytes;
        },
    }).OpenSource(source);

    assert.deepEqual(fetched, [genericPath]);
    assert.deepEqual(catalog.ListHulls(), [ "ab1_t1" ]);
    const hull = await catalog.GetHullAsync("AB1_T1");
    assert.equal(hull._type, "EveSOFDataHull");
    assert.equal(hull.name, "ab1_t1");
    assert.equal(hull.geometryResFilePath, "res:/ab1_t1.gr2");
    assert.deepEqual(fetched, [genericPath, hullPath]);
});

test("lazy loading probes the resfile index for materials, so an unpublished one is absent", async () =>
{
    const basePath = "res:/dx9/model/spaceobjectfactory";
    const indexed = `${basePath}/materials/grey_graphite_polished.black`;
    let exists = null;
    const source = {
        target: "eve",
        build: "3579973",
        Match()
        {
            return [`${basePath}/generic.black`, indexed.toUpperCase()].map(logicalPath => ({ logicalPath }));
        },
        async Fetch()
        {
            return { bytes: { materialPrefixes: [], variants: [] } };
        },
    };
    const repository = new CjsToolSofRepository({
        async createSof(options)
        {
            exists = options.lazyData.exists;
            const sof = (await EveSOF.Create({ data: CreateData() }));
            sof.Initialize = async services =>
            {
                assert.equal(services, blue);
            };
            sof.GetSofLibraryBuilder = () => ({});
            return sof;
        },
    });
    await repository.OpenSource(source);

    assert.equal(exists(indexed), true);
    assert.equal(exists(indexed.toUpperCase()), true, "case-insensitive, as the index is");
    assert.equal(exists(`${basePath}/materials/grey_blue_graffiti_colorshift_matt.black`), false);
});

test("SOF files load through Blue's resMan under the build's own protocol, never as bytes", async () =>
{
    const genericPath = "res:/dx9/model/spaceobjectfactory/generic.black";
    const source = {
        target: "eve",
        build: "3435006",
        Match()
        {
            return [ { logicalPath: genericPath } ];
        },
        async Fetch()
        {
            return { bytes: new Uint8Array(0) };
        },
    };
    const loaded = [];
    const resManLoadObject = blue.resMan.LoadObject;
    blue.resMan.LoadObject = async path =>
    {
        loaded.push(path);
        return { materialPrefixes: [], variants: [] };
    };
    try
    {
        let lazySource = null;
        await new CjsToolSofRepository({
            async createSof(options)
            {
                lazySource = options.lazyData.source;
                const sof = await EveSOF.Create({ data: CreateData() });
                sof.Initialize = async services =>
                {
                    assert.equal(services, blue);
                };
                sof.GetSofLibraryBuilder = () => ({});
                return sof;
            },
        }).OpenSource(source);

        const record = await lazySource(genericPath);

        assert.deepEqual(record, { materialPrefixes: [], variants: [] });
        assert.deepEqual(loaded, [ "eve3435006:/dx9/model/spaceobjectfactory/generic.black" ]);
        assert.equal(CjsToolBlueHost.getBuildProtocol(source), "eve3435006");
        assert.equal(blue.paths.FileExists("eve3435006:/dx9/model/spaceobjectfactory/generic.black"), true);
    }
    finally
    {
        blue.resMan.LoadObject = resManLoadObject;
    }
});

test("default expansion applies registered combined-runtime class defaults", async t =>
{
    const { EveShip2 } = await import("@carbonenginejs/runtime/trinity");
    t.mock.method(EveShip2.prototype, "Initialize", () =>
    {
        throw new Error("Default expansion must not initialize the ship");
    });
    const sparse = { _type: "EveShip2", name: "authored", mesh: { _type: "Tr2Mesh", name: "hull" } };
    const expanded = await ExpandSofDefaults(sparse);

    assert.notEqual(expanded, sparse);
    assert.equal(expanded._type, "EveShip2");
    assert.equal(expanded.display, true);
    assert.equal(expanded.name, "authored");
    assert.equal(expanded.mesh._type, "Tr2Mesh");
    assert.equal(expanded.mesh.name, "hull");
    assert.notEqual(expanded.mesh, sparse.mesh);
    assert.deepEqual(sparse, { _type: "EveShip2", name: "authored", mesh: { _type: "Tr2Mesh", name: "hull" } });
});

const SOF_DATA_PATH_FOR_TEST = "res:/dx9/model/spaceobjectfactory/data.black";

/** A real SOF parameter, as the black reader produces: the catalog answers through GetValue. */
function Parameter(name, value)
{
    const parameter = new EveSOFDataParameter();
    parameter.name = name;
    parameter.value.set(value);
    return parameter;
}

// SetData takes built records, as resMan builds them from the SOF files: a hull or decal set holding these values.
function Hull(values)
{
    return Object.assign(new EveSOFDataHull(), values);
}

function DecalSet(values)
{
    return Object.assign(new EveSOFDataHullDecalSet(), values);
}

// A material record holding these values; its parameters are already built (Parameter).
function Material(values)
{
    return Object.assign(new EveSOFDataMaterial(), values);
}

// A faction, race or pattern record built from its values, its sets, layers and projections with it.
function Faction(values)
{
    return EveSOFDataFaction.from(values);
}

function Race(values)
{
    return EveSOFDataRace.from(values);
}

function Pattern(values)
{
    return EveSOFDataPattern.from(values);
}

function CreateData()
{
    return {
        hull: [
            Hull({
                name: "zz1_t1",
                buildClass: 0,
                geometryResFilePath: "res:/zz1_t1.gr2",
                opaqueAreas: [],
            }),
            Hull({
                name: "ab1_t1",
                buildClass: 0,
                geometryResFilePath: "res:/ab1_t1.gr2",
                boundingSphere: [0, 0, 0, 1],
                opaqueAreas: [],
                decalSets: [
                    DecalSet({ visibilityGroup: "primary", items: [] }),
                    DecalSet({ visibilityGroup: "police", items: [] }),
                ],
            }),
        ],
        faction: [Faction({
            name: "amarrbase",
            visibilityGroupSet: {
                visibilityGroups: [ { str: "primary" }, { str: "holiday_19" } ],
            },
        })],
        race: [Race({ name: "amarr" })],
        material: [
            Material({
                name: "gold",
                parameters: [ Parameter("PaintColor", [1, 2, 3, 4]) ],
            }),
            Material({
                name: "silver",
                parameters: [ Parameter("PaintColor", [5, 6, 7, 8]) ],
            }),
        ],
        layout: [{ name: "antennae" }],
        pattern: [
            Pattern({
                name: "stripes",
                layer1: { textureName: "PatternTex" },
                projections: [{
                    name: "ab1_t1",
                    transformLayer1: { position: [1, 2, 3] },
                }],
            }),
            Pattern({
                name: "alpha",
                layer1: { textureName: "PatternTex" },
                projections: [{
                    name: "AB1_T1",
                    transformLayer1: {},
                }],
            }),
        ],
        generic: new EveSOFDataGeneric(),
    };
}
