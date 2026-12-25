import assert from "node:assert/strict";
import test from "node:test";
import { CjsToolHttpProxy } from "../src/proxy/CjsToolHttpProxy.js";
import { CjsToolSofRepository } from "../src/sof/CjsToolSofRepository.js";

// Opt in with a build's tools resource base, for example
// CJS_SOF_LAYOUT_RESOURCE_BASE=http://127.0.0.1:5510/eve/latest.
// Files are read through tools HTTP only; no game data is checked in.
const resourceBase = process.env.CJS_SOF_LAYOUT_RESOURCE_BASE;
const skip = !resourceBase;

const SOF = "res:/dx9/model/spaceobjectfactory";
const HANGAR = "mdeha01:deathless:deathless";

/** The build as an exact source over tools HTTP: its file list, and its files' bytes. `fetched` lists what was read. */
async function CreateSource()
{
    const build = await (await fetch(`${resourceBase}/build`)).json();
    const paths = await (await fetch(`${resourceBase}/resfiles`)).json();
    const fetched = [];

    return {
        target: build.target,
        game: build.game,
        provider: build.provider,
        buildRef: build.build,
        build: build.build,
        client: build.client,
        paths,
        fetched,
        Match()
        {
            return paths.map(logicalPath => ({ logicalPath }));
        },
        async Fetch(logicalPath)
        {
            fetched.push(logicalPath);
            const response = await fetch(`${resourceBase}/resources/${logicalPath.slice("res:/".length)}`);
            if (!response.ok) throw new Error(`${logicalPath}: HTTP ${response.status}`);
            return { bytes: new Uint8Array(await response.arrayBuffer()) };
        },
    };
}

// One source for every test: a build's files are registered once (CjsToolBlueHost.registerBuild), so a second source
// of the same build would never be asked, and its `fetched` would stay empty.
const source = skip ? null : await CreateSource();

/** Every object in a values graph, depth first. */
function* Walk(value)
{
    if (!value || typeof value !== "object") return;
    yield value;
    for (const child of Object.values(value)) yield* Walk(child);
}

/** The root name of each document, as the server decodes the file. */
function DocumentNames(paths)
{
    return Promise.all(paths.map(async path =>
    {
        const file = path.slice("res:/".length).replace(/\.red$/u, ".black");
        const response = await fetch(`${resourceBase}/resources/${file}?format=json`);
        assert.equal(response.status, 200, file);
        return (await response.json()).object.name;
    }));
}

test("a real hull answers with every child and controller document it names", { skip }, async () =>
{
    const catalog = await new CjsToolSofRepository().OpenSource(source);
    const hull = await catalog.GetHullAsync("mdeha01");
    const values = await catalog.BuildValuesAsync(HANGAR);

    assert.ok(hull.children.length > 0 && hull.controllers.length > 0, "the hull names documents");
    assert.deepEqual(values.effectChildren.map(child => child.name), await DocumentNames(hull.children.map(child => child.redFilePath)));
    assert.deepEqual(values.controllers.map(controller => controller.name), await DocumentNames(hull.controllers.map(controller => controller.path)));
});

test("the real deathless hangar keeps every available placement, and its DNA route answers 200", { skip }, async context =>
{
    const dna = `${HANGAR}:layout?deathless_hangar`;
    const repository = new CjsToolSofRepository();
    const catalog = await repository.OpenSource(source);
    const values = await catalog.BuildValuesAsync(dna);
    assert.equal(values._type, "EveStation2");

    // Every hull the layout names was read if the build holds it, and is absent if not.
    const indexed = new Set(source.paths);
    const missing = new Set();
    for (const { descriptor } of Walk(await catalog.GetLayoutAsync("deathless_hangar")))
    {
        if (!descriptor || !descriptor.hull) continue;
        for (const hull of descriptor.hull.split(";"))
        {
            const path = `${SOF}/hulls/${hull}.black`;
            assert.equal(source.fetched.includes(path), indexed.has(path), hull);
            if (!indexed.has(path)) missing.add(hull);
        }
    }
    assert.ok(missing.has("mmipr_xl_01a"));

    // The answer holds placed hulls the layout names, instanced ones among them. Which placements a build places is
    // the layout's to decide (its conditions, distributions and seed), so only that some are placed is asserted.
    const geometry = new Set();
    let instances = 0;
    for (const value of Walk(values.effectChildren.find(child => child.name === "layouts")))
    {
        if (value.geometryResPath) geometry.add(value.geometryResPath);
        if (value._type === "Tr2RuntimeInstanceData") instances += value.rows.length;
    }
    assert.ok(instances > 0);
    let placedHulls = 0;
    for (const { descriptor } of Walk(await catalog.GetLayoutAsync("deathless_hangar")))
    {
        if (!descriptor || !descriptor.hull) continue;
        for (const name of descriptor.hull.split(";"))
        {
            if (missing.has(name)) continue;
            const hull = await catalog.GetHullAsync(name);
            if (hull.geometryResFilePath && geometry.has(hull.geometryResFilePath)) placedHulls++;
        }
    }
    assert.ok(placedHulls > 0);

    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async ResolveTargetBuild() { return source; },
            async OpenTarget() { return source; },
        },
        sof: repository,
    });
    const server = proxy.CreateServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    context.after(() => new Promise(resolve => server.close(resolve)));
    const root = `http://127.0.0.1:${server.address().port}/eve/${source.build}/sof`;
    const response = await fetch(`${root}/dna/${dna}`);
    assert.equal(response.status, 200);
    assert.equal((await response.json())._type, "EveStation2");
    assert.equal((await fetch(`${root}/hulls/mmipr_xl_01a`)).status, 404);
});

// CCP never published some materials that factions name: the Victorious
// Venom factions (tournament-xx-bs, tournament-xx) name
// grey_blue_graffiti_colorshift_matt, lavatiger names rock_lightgray_sand, and
// the Sponsored Security faction (crisis_upwell) names
// cosm_silver_brushed_011_004_096. In game these skins render with the stock grey. Carbon's GetMaterialData
// returns nullptr for such a name (EveSOFDataMgr.cpp:273-281) and the build
// carries on; the lazy catalog must too.
const DNAS = [
    [ "Python Victorious Venom", "conb1_xx:tournament-xx-bs:concord:material?none;none;none;none:pattern?xx_prize;purple_graffiti_colorshift_polished;green_neon_graffiti_polished", "grey_blue_graffiti_colorshift_matt" ],
    [ "Enforcer Victorious Venom", "conc1_t1:tournament-xx:concord:material?none;none;none;none:pattern?xx_prize;purple_graffiti_colorshift_polished;green_neon_graffiti_polished", "grey_blue_graffiti_colorshift_matt" ],
    [ "Apocalypse Lavacore", "ab1_t1:lavatiger:amarr:material?orange_fire_polished;black_gunmetal_metallic;black_deadstar_matt;none:pattern?lavatiger_amarr;orange_burnt_mirror;black_gunmetal_metallic:respathinsert?base", "rock_lightgray_sand" ],
    [ "Skybreaker Sponsored Security", "uwf01_t1:crisis_upwell:concord:pattern?crisis_upwell;grey_graphite_polished;orange_bumble_bright_polished", "cosm_silver_brushed_011_004_096" ],
];

/** Builds one real DNA through a lazy catalog, its unpublished material absent and never fetched. */
async function BuildsWithMaterialAbsent(dna, missing)
{
    const path = `${SOF}/materials/${missing}.black`;
    assert.equal(source.paths.includes(path), false, "the material is unpublished");

    const catalog = await new CjsToolSofRepository().OpenSource(source);
    const values = await catalog.BuildValuesAsync(dna);

    assert.equal(typeof values._type, "string", "the DNA builds");
    assert.equal(await catalog.GetMaterialAsync(missing), null, "the unpublished material is absent");
    assert.equal(source.fetched.includes(path), false, "an unindexed material is never fetched");
}

for (const [ name, dna, missing ] of DNAS)
{
    test(`the real ${name} DNA builds with its unpublished material absent`, { skip }, () => BuildsWithMaterialAbsent(dna, missing));
}
