import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resFileAddress } from "@carbonenginejs/runtime/utils/resfile";
import {
    CjsToolIndexOverlayStore,
    CjsToolIndexTargetProfileRegistry,
    CjsToolHttpProxy,
    CjsToolIndex,
    CjsToolSdeSource,
    CjsToolTargetRegistry,
    ESI_COMPATIBILITY_DATE,
} from "../src/index.js";
import { assertOkResponse } from "../src/utils.js";
import { CjsToolBlack } from "../src/black/CjsToolBlack.js";

const FixtureDirectory = path.dirname(fileURLToPath(import.meta.url));

test("serves health without the removed legacy SOF routes", async context =>
{
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open()
            {}
        }
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const address = server.address();
    const root = `http://127.0.0.1:${address.port}`;
    const health = await fetch(`${root}/v1/health`);

    assert.equal(health.status, 200);
    assert.equal(health.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await health.json(), {
        ok: true,
        service: "@carbonenginejs/tools-core",
        protocol: "carbon.tools",
        protocolVersion: 1,
        capabilities: {
            resources: true,
            audio: false,
            sde: false,
            dna: false,
            skin: false,
            skinr: false,
            skinrStore: false,
            plexRate: false,
        market: false,
            market: false,
            identity: false,
            weapons: false,
            icons: false,
            map: false,
            dogma: false,
            industry: false,
            fitting: false,
            skills: false,
            sofCatalog: false,
            auth: false,
        },
        // Reported so a consumer that also calls ESI can agree with this service
        // rather than pinning its own date - the failure that guards against is
        // silent and total. See CjsToolEsiCompatibilityDate.
        esiCompatibilityDate: ESI_COMPATIBILITY_DATE,
    });

    for (const route of [ "/v1/sof/values", "/v1/sof/document" ])
    {
        const response = await fetch(`${root}${route}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ dna: "rifter:minmatar:minmatar" })
        });

        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { error: "Not found" });
    }
});

test("serves exact-build GPU-free SOF catalogs and DNA model values", async context =>
{
    let openTargetCount = 0;
    let openSofCount = 0;
    const builtDna = [];
    const expandedDna = [];
    const source = {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: "latest",
        build: "3435006",
        client: "tranquility",
        Match()
        {
            return [];
        },
        async Fetch()
        {
            throw new Error("Injected SOF catalog should not fetch directly");
        },
    };
    const catalog = {
        ...source,
        ListHulls: () => [ "ab1_t1", "zz1_t1" ],
        ListFactions: () => [ "amarrbase" ],
        ListRaces: () => [ "amarr" ],
        ListMaterials: () => [ "gold" ],
        ListLayouts: () => [ "antennae" ],
        ListPatterns: () => [ "alpha", "stripes" ],
        ListHullPatterns: hull => hull === "ab1_t1"
            ? [ "alpha", "stripes" ]
            : hull === "zz1_t1" ? [] : null,
        async ListHullPatternsAsync(hull)
        {
            return this.ListHullPatterns(hull);
        },
        GetHull: name => name === "ab1_t1" ? { name: "ab1_t1" } : null,
        GetFaction: name => name === "amarrbase" ? { name: "amarrbase" } : null,
        GetRace: name => name === "amarr" ? { name: "amarr" } : null,
        GetMaterial: name => name === "gold"
            ? { name: "gold", parameters: { PaintColor: [1, 2, 3, 4] } }
            : null,
        GetLayout: name => name === "antennae" ? { name: "antennae" } : null,
        async GetHullAsync(name) { return this.GetHull(name); },
        async GetFactionAsync(name) { return this.GetFaction(name); },
        async GetRaceAsync(name) { return this.GetRace(name); },
        async GetMaterialAsync(name) { return this.GetMaterial(name); },
        async GetLayoutAsync(name) { return this.GetLayout(name); },
        GetPatternHull(pattern, hull)
        {
            return pattern === "stripes" && hull === "ab1_t1"
                ? { layerAndProjection: [{ layer: { textureName: "PatternTex" } }] }
                : null;
        },
        async GetPatternHullAsync(pattern, hull)
        {
            return this.GetPatternHull(pattern, hull);
        },
        InspectDna(dna)
        {
            if (dna.startsWith("missing:"))
            {
                return { buildable: false, valid: false, error: "unknown-hull" };
            }
            if (!dna.includes(":"))
            {
                return { buildable: false, valid: false, error: "not-enough-parts" };
            }
            return { buildable: true, valid: true, error: null };
        },
        async InspectDnaAsync(dna) { return this.InspectDna(dna); },
        GetDnaVisibilityGroups(dna)
        {
            if (dna.includes(":unbuildable")) return null;

            return {
                dna,
                declared: [ "primary" ],
                authored: [ "police", "primary" ],
                visible: [ "primary" ],
                hidden: [ "police" ],
                sets: [],
            };
        },
        async GetDnaVisibilityGroupsAsync(dna)
        {
            return this.GetDnaVisibilityGroups(dna);
        },
        async BuildValuesAsync(dna)
        {
            builtDna.push(dna);
            if (dna.includes(":unbuildable")) return null;

            return { _type: "EveShip2", dna };
        },
        async BuildExpandedValuesAsync(dna)
        {
            expandedDna.push(dna);
            if (dna.includes(":unbuildable")) return null;

            return {
                _type: "EveShip2",
                dna,
                display: true,
                reflectionMode: 3,
            };
        },
    };
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async ResolveTargetBuild(target, build)
            {
                assert.equal(target, "eve");
                assert.ok([ "latest", "3435006" ].includes(build));

                return {
                    target,
                    game: "Eve",
                    provider: "ccp",
                    buildRef: build,
                    build: "3435006",
                    client: "tranquility",
                    source: build === "latest" ? "latest-remote-metadata" : "exact",
                };
            },
            async OpenTarget(target, build, options)
            {
                assert.equal(target, "eve");
                assert.equal(build, "3435006");
                assert.deepEqual(options, { client: "tranquility" });
                openTargetCount++;

                return source;
            },
        },
        sof: {
            async OpenSource(received)
            {
                assert.equal(received, source);
                openSofCount++;

                return catalog;
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}/eve/latest/sof`;
    const collections = {
        hulls: [ "ab1_t1", "zz1_t1" ],
        factions: [ "amarrbase" ],
        races: [ "amarr" ],
        materials: [ "gold" ],
        layouts: [ "antennae" ],
        patterns: [ "alpha", "stripes" ],
    };

    for (const [name, expected] of Object.entries(collections))
    {
        const response = await fetch(`${root}/${name}`);

        assert.equal(response.status, 200, name);
        assert.deepEqual(await response.json(), expected, name);
        assert.equal(response.headers.get("x-carbon-target"), "eve");
        assert.equal(response.headers.get("x-carbon-build"), "3435006");
    }

    assert.deepEqual(await (await fetch(`${root}/hulls/AB1_T1`)).json(), {
        name: "ab1_t1",
    });
    assert.deepEqual(await (await fetch(`${root}/factions/AMARRBASE`)).json(), {
        name: "amarrbase",
    });
    assert.deepEqual(await (await fetch(`${root}/races/AMARR`)).json(), {
        name: "amarr",
    });
    assert.deepEqual(await (await fetch(`${root}/materials/GOLD`)).json(), {
        name: "gold",
        parameters: { PaintColor: [1, 2, 3, 4] },
    });
    assert.deepEqual(await (await fetch(`${root}/layouts/ANTENNAE`)).json(), {
        name: "antennae",
    });
    assert.deepEqual(await (await fetch(
        `${root}/patterns/STRIPES/hulls/AB1_T1`,
    )).json(), {
        layerAndProjection: [{ layer: { textureName: "PatternTex" } }],
    });
    const hullPatterns = await fetch(`${root}/hulls/AB1_T1/patterns/`);
    assert.equal(hullPatterns.status, 200);
    assert.deepEqual(await hullPatterns.json(), [ "alpha", "stripes" ]);
    assert.equal(hullPatterns.headers.get("x-carbon-sof-hull"), "ab1_t1");
    assert.deepEqual(
        await (await fetch(`${root}/hulls/zz1_t1/patterns`)).json(),
        [],
    );

    const literalDna = "ab1_t1:amarrbase:amarr:pattern?stripes;none;none";
    const encodedDna = literalDna.replace("?", "%3F");
    const literal = await fetch(`${root}/dna/${literalDna}`);
    const encoded = await fetch(`${root}/dna/${encodedDna}`);

    assert.equal(literal.status, 200);
    assert.equal(encoded.status, 200);
    assert.equal((await literal.json())._type, "EveShip2");
    assert.equal((await encoded.json())._type, "EveShip2");
    assert.deepEqual(builtDna, [ literalDna, literalDna ]);

    const expanded = await fetch(`${root}/dna/${encodedDna}/expanded`);
    assert.equal(expanded.status, 200);
    assert.equal(expanded.headers.get("x-carbon-answer"), "sof-dna-expanded");
    assert.deepEqual(await expanded.json(), {
        _type: "EveShip2",
        dna: literalDna,
        display: true,
        reflectionMode: 3,
    });
    assert.deepEqual(expandedDna, [ literalDna ]);

    assert.equal((await fetch(
        `${root}/dna/ab1_t1:amarrbase:amarr/document`,
    )).status, 400);

    assert.equal((await fetch(`${root}/hulls/missing`)).status, 404);
    assert.equal((await fetch(`${root}/hulls/missing/patterns`)).status, 404);
    assert.equal((await fetch(
        `${root}/patterns/missing/hulls/ab1_t1`,
    )).status, 404);
    assert.equal((await fetch(
        `${root}/patterns/stripes/hulls/missing`,
    )).status, 404);
    assert.equal((await fetch(
        `${root}/dna/missing:amarrbase:amarr`,
    )).status, 404);
    assert.equal((await fetch(
        `${root}/dna/ab1_t1:amarrbase:unbuildable`,
    )).status, 404);
    const visibility = await fetch(`${root}/dna/ab1_t1:amarrbase:amarr/visibilityGroups`);

    assert.equal(visibility.status, 200);
    assert.deepEqual(await visibility.json(), {
        dna: "ab1_t1:amarrbase:amarr",
        declared: [ "primary" ],
        authored: [ "police", "primary" ],
        visible: [ "primary" ],
        hidden: [ "police" ],
        sets: [],
    });
    assert.equal(visibility.headers.get("x-carbon-build"), "3435006");
    assert.equal((await fetch(
        `${root}/dna/ab1_t1:amarrbase:unbuildable/visibilityGroups`,
    )).status, 404);
    assert.equal((await fetch(
        `${root}/dna/missing:amarrbase:amarr/visibilityGroups`,
    )).status, 404);
    assert.equal((await fetch(
        `${root}/dna/ab1_t1:amarrbase:amarr/unknownTopic`,
    )).status, 400);
    assert.equal((await fetch(`${root}/dna/malformed`)).status, 400);
    assert.equal((await fetch(`${root}/hulls/not%20safe`)).status, 400);
    assert.equal((await fetch(`${root}/patterns/stripes`)).status, 400);
    assert.equal((await fetch(`${root}/generic`)).status, 404);
    assert.equal(openTargetCount, 1);
    assert.equal(openSofCount, 1);
});

test("answers browser CORS preflight without an authentication contract", async context =>
{
    const proxy = new CjsToolHttpProxy({
        indexes: { Open() {} },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const address = server.address();
    const root = `http://127.0.0.1:${address.port}`;
    const preflight = await fetch(`${root}/eve/latest/skin`, {
        method: "OPTIONS",
        headers: {
            origin: "http://127.0.0.1:8080",
            "access-control-request-method": "GET",
            "access-control-request-headers": "content-type",
        },
    });

    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    assert.equal(
        preflight.headers.get("access-control-allow-headers"),
        [
            "Accept",
            "Accept-Language",
            "Content-Type",
            "If-None-Match",
            "If-Range",
            "Range",
        ].join(", "),
    );
    assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");
    assert.equal(await preflight.text(), "");

    const health = await fetch(`${root}/v1/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("access-control-allow-origin"), "*");
});

test("serves exact EVE SDE catalogs, generic tables, and records", async context =>
{
    const row = Object.freeze({
        table: "types",
        id: "587",
        payload: { name: { en: "Rifter" }, graphicID: 42 },
    });
    const source = {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        build: "3435006",
        async Describe()
        {
            return {
                schema: "carbon.sde.sqlite",
                version: 1,
                target: "eve",
                game: "Eve",
                provider: "ccp",
                buildRef: "latest",
                build: "3435006",
                tables: [ { name: "types", rowCount: 1 } ],
            };
        },
        async Resolve(selection)
        {
            assert.deepEqual(selection, { typeID: "587" });
            return {
                typeID: "587",
                graphicID: "42",
                skinID: null,
                dna: "rifter:minmatar:minmatar",
            };
        },
        async QueryDna(query, options)
        {
            assert.equal(query, "rifter");
            assert.deepEqual(options, { limit: "40" });

            return { query, total: 1, truncated: false, matches: [ { dna: "rifter:minmatar:minmatar" } ] };
        },
        Table(name)
        {
            // A name this fixture does not carry answers as a missing table,
            // which is how the retired `sde/resolve` spelling now 404s.
            if (name !== "types")
            {
                return { name, async Count() { return null; } };
            }

            return {
                name,
                async Count()
                {
                    return 1;
                },
                async Get(id)
                {
                    return String(id) === "587" ? row : null;
                },
                async List(options)
                {
                    assert.deepEqual(options, { limit: "1", offset: undefined });
                    return [ row ];
                },
                async Search(query, options)
                {
                    assert.equal(query, "rifter");
                    assert.deepEqual(options, { limit: undefined, offset: undefined });
                    return [ row ];
                },
                async Find(field, value, options)
                {
                    assert.equal(field, "groupID");
                    assert.equal(value, "25");
                    assert.deepEqual(options, {
                        limit: undefined,
                        offset: undefined,
                        contains: false,
                    });
                    return [ row ];
                },
            };
        },
    };
    const proxy = new CjsToolHttpProxy({
        sde: {
            async OpenTarget(target, build)
            {
                assert.equal(target, "eve");
                assert.equal(build, "latest");
                return source;
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const address = server.address();
    const root = `http://127.0.0.1:${address.port}`;
    const health = await fetch(`${root}/v1/health`);

    assert.deepEqual((await health.json()).capabilities, {
        resources: false,
        audio: false,
        sde: true,
        dna: true,
        skin: true,
        skinr: true,
        skinrStore: false,
        plexRate: false,
        market: false,
        identity: false,
        weapons: true,
        icons: true,
        map: true,
        dogma: true,
        industry: true,
        fitting: true,
        skills: true,
        sofCatalog: false,
        auth: false,
    });

    const catalog = await fetch(`${root}/eve/latest/sde`);

    assert.equal(catalog.status, 200);
    assert.equal((await catalog.json()).tables[0].name, "types");

    const table = await fetch(`${root}/eve/latest/sde/types?limit=1`);

    assert.equal(table.status, 200);
    assert.deepEqual(await table.json(), {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        build: "3435006",
        table: "types",
        rowCount: 1,
        limit: 1,
        offset: 0,
        items: [ row ],
    });

    const record = await fetch(`${root}/eve/latest/sde/types/587`);

    assert.equal(record.status, 200);
    assert.equal((await record.json()).payload.name.en, "Rifter");

    const search = await fetch(`${root}/eve/latest/sde/types?query=rifter`);

    assert.equal(search.status, 200);
    assert.equal((await search.json()).items[0].id, "587");

    const filtered = await fetch(`${root}/eve/latest/sde/types?field=groupID&value=25`);
    const filteredBody = await filtered.json();

    assert.equal(filtered.status, 200);
    assert.deepEqual(filteredBody.filter, {
        field: "groupID",
        operator: "equals",
        value: "25",
    });
    assert.equal(filteredBody.items[0].id, "587");

    // `resolve` is a question, not a table, so it is not under `sde` — and the
    // old spelling must be gone rather than quietly aliased.
    const resolved = await fetch(`${root}/eve/latest/dna/resolve?typeID=587`);

    assert.equal(resolved.status, 200);
    assert.equal((await resolved.json()).dna, "rifter:minmatar:minmatar");

    const searched = await fetch(`${root}/eve/latest/dna/search?q=rifter&limit=40`);

    assert.equal(searched.status, 200);
    assert.equal((await searched.json()).matches[0].dna, "rifter:minmatar:minmatar");

    for (const retired of [ "sde/resolve?typeID=587", "sde/dna?q=rifter" ])
    {
        assert.equal((await fetch(`${root}/eve/latest/${retired}`)).status, 404);
    }
});

test("answers a DNA resolve that selects nothing as 404 and an ambiguous one as 409", async context =>
{
    const Coded = (message, code) => Object.assign(new Error(message), { code });
    const source = {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        build: "3435006",
        async Resolve(selection)
        {
            if (selection.name === "Apocalypse Tyrantbreaker")
            {
                throw Coded(`SDE name "${selection.name}" not found`, "CJS_SDE_NOT_FOUND");
            }
            if (selection.name === "Twin")
            {
                throw Coded(`SDE name "${selection.name}" is ambiguous (2 identities)`, "CJS_SDE_AMBIGUOUS");
            }
            throw new Error("database exploded");
        },
    };
    const proxy = new CjsToolHttpProxy({ sde: { async OpenTarget() { return source; } } });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}`;

    const missing = await fetch(`${root}/eve/latest/dna/resolve?name=Apocalypse%20Tyrantbreaker`);
    const missingBody = await missing.json();

    assert.equal(missing.status, 404);
    assert.match(missingBody.error, /Apocalypse Tyrantbreaker/);
    assert.deepEqual(missingBody.selection, { name: "Apocalypse Tyrantbreaker" });

    assert.equal((await fetch(`${root}/eve/latest/dna/resolve?name=Twin`)).status, 409);

    // Anything uncoded is still the tool's failure, not the caller's.
    const broken = await fetch(`${root}/eve/latest/dna/resolve?name=Other`);

    assert.equal(broken.status, 500);
    assert.equal((await broken.json()).error, "Internal tool error");
});

test("identifies a DNA by its first exact match, falling back to its base", async context =>
{
    // A real source over fixture tables, so the DNA index and the match rule
    // are the ones the service runs.
    const tables = {
        types: {
            587: { _key: 587, name: { en: "Rifter" }, graphicID: 42, published: true },
        },
        graphics: {
            42: { _key: 42, sofHullName: "rifter", sofFactionName: "minmatar", sofRaceName: "minmatar" },
        },
        skins: {
            9001: { _key: 9001, internalName: "Test Skin", types: [ 587 ], skinMaterialID: 7001 },
        },
        skinMaterials: {
            7001: { materialSetID: 6001, graphicMaterialSetID: 5001 },
        },
        materialSets: {
            6001: { name: "Test Material Set" },
        },
        graphicMaterialSets: {
            5001: {
                sofFactionName: "angel",
                material1: "metallic",
                material2: "paint",
                material3: "none",
                material4: "none",
                sofPatternName: "stripes",
                patternMaterial1: "red",
                patternMaterial2: "black",
            },
        },
    };
    const source = new CjsToolSdeSource(
        { async LoadTables() { return tables; } },
        { target: "eve", game: "Eve", provider: "ccp", build: "3435006" },
    );
    const proxy = new CjsToolHttpProxy({ sde: { async OpenTarget() { return source; } } });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}/eve/latest/dna`;
    const Identify = dna => fetch(`${root}/identify?dna=${encodeURIComponent(dna)}`);
    const skinDna = "rifter:angel:minmatar:material?metallic;paint;none;none:pattern?stripes;red;black";

    const skin = await Identify(skinDna);
    const skinBody = await skin.json();

    assert.equal(skin.status, 200);
    assert.equal(skinBody.typeID, "587");
    assert.equal(skinBody.typeName, "Rifter");
    assert.equal(skinBody.skinID, "9001");
    assert.equal(skinBody.skinName, "Test Skin");
    assert.equal(skinBody.dna, skinDna);

    // The clauses match in any order; the answer carries the record's own DNA.
    const reordered = await Identify("rifter:angel:minmatar:pattern?stripes;red;black:material?metallic;paint;none;none");
    const reorderedBody = await reordered.json();

    assert.equal(reordered.status, 200);
    assert.equal(reorderedBody.skinID, "9001");
    assert.equal(reorderedBody.dna, skinDna);

    // A skin's base carries the skin's faction, which is no hull's base, so a
    // skinned DNA with a clause the index does not model is not known.
    assert.equal((await Identify(`${skinDna}:layout?wide`)).status, 404);

    // A clause the index does not model matches nothing whole; the base names
    // the hull.
    const hull = await Identify("rifter:minmatar:minmatar:layout?wide");
    const hullBody = await hull.json();

    assert.equal(hull.status, 200);
    assert.equal(hullBody.typeID, "587");
    assert.equal(hullBody.typeName, "Rifter");
    assert.equal(hullBody.skinID, null);
    assert.equal(hullBody.dna, "rifter:minmatar:minmatar");

    const unknown = await Identify("punisher:amarr:amarr");
    const unknownBody = await unknown.json();

    assert.equal(unknown.status, 404);
    assert.match(unknownBody.error, /punisher:amarr:amarr/);
    assert.deepEqual(unknownBody.selection, { dna: "punisher:amarr:amarr" });

    assert.equal((await fetch(`${root}/identify`)).status, 400);

    // A hull resolved without a skin carries its type's name too.
    const resolved = await fetch(`${root}/resolve?typeID=587`);

    assert.equal((await resolved.json()).typeName, "Rifter");
});

test("serves resource resolution and validated fetch-to-cache requests", async context =>
{
    const resolution = Object.freeze({
        provider: "ccp",
        build: "3435006",
        logicalPath: "res:/dx9/model/ship/test.gr2",
    });
    let openTargetCount = 0;
    const proxy = new CjsToolHttpProxy({
        indexes: {
            ListTargets()
            {
                return [
                    {
                        id: "eve",
                        game: "Eve",
                        provider: "ccp",
                        client: null,
                        libraries: [ "audio", "character" ],
                        topics: [ "app", "res", "sde" ],
                    },
                ];
            },
            async ResolveTargetBuild(target, build)
            {
                assert.equal(target, "eve");
                assert.ok([ "latest", "3435006" ].includes(build));

                return {
                    target: "eve",
                    game: "Eve",
                    provider: "ccp",
                    buildRef: build,
                    build: "3435006",
                    client: "tranquility",
                    source: build === "latest" ? "latest-remote-metadata" : "exact",
                };
            },
            async OpenTarget(target, build, options)
            {
                assert.equal(target, "eve");
                assert.equal(build, "3435006");
                assert.deepEqual(options, { client: "tranquility" });
                openTargetCount++;

                return {
                    async Fetch(logicalPath, options)
                    {
                        assert.equal(logicalPath, "res:/dx9/model/ship/short.gr2");
                        assert.deepEqual(options, { indexName: undefined, refresh: false });

                        return {
                            resolution: {
                                target: "eve",
                                game: "Eve",
                                provider: "ccp",
                                build: "3435006",
                                logicalPath,
                                record: {
                                    checksum: "0123456789abcdef0123456789abcdef",
                                },
                            },
                            bytes: new TextEncoder().encode("short-resource"),
                        };
                    },
                };
            },
            async ResolveBuild(options)
            {
                assert.deepEqual(options, {
                    game: "eve",
                    provider: "ccp",
                    build: "latest",
                    client: undefined,
                });

                return {
                    game: "Eve",
                    provider: "ccp",
                    buildRef: "latest",
                    build: "3435006",
                    client: "tranquility",
                    source: "latest-remote-metadata",
                };
            },
            async Open(sourceOptions)
            {
                assert.deepEqual(sourceOptions, { provider: "ccp", build: "3435006" });

                return {
                    Resolve(logicalPath, options)
                    {
                        assert.equal(logicalPath, resolution.logicalPath);
                        assert.deepEqual(options, {});

                        return resolution;
                    },
                    async Fetch(logicalPath, options)
                    {
                        assert.equal(logicalPath, resolution.logicalPath);
                        assert.deepEqual(options, { refresh: false });

                        return {
                            resolution,
                            byteLength: 42,
                            cacheHit: true,
                            cachePath: "C:\\cache\\ResFiles\\aa\\content",
                        };
                    },
                };
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const address = server.address();
    const root = `http://127.0.0.1:${address.port}`;
    const headers = {
        "content-type": "application/json",
    };
    const health = await fetch(`${root}/v1/health`, { headers });
    const healthBody = await health.json();

    assert.equal(health.status, 200);
    assert.deepEqual(healthBody.capabilities, {
        resources: true,
        audio: false,
        sde: false,
        dna: false,
        skin: false,
        skinr: false,
        skinrStore: false,
        plexRate: false,
        market: false,
        identity: false,
        weapons: false,
        icons: false,
        map: false,
        dogma: false,
        industry: false,
        fitting: false,
        skills: false,
        sofCatalog: false,
        auth: false,
    });

    const targetResponse = await fetch(`${root}/targets`, { headers });

    assert.equal(targetResponse.status, 200);
    assert.deepEqual(await targetResponse.json(), {
        targets: [
            {
                id: "eve",
                game: "Eve",
                provider: "ccp",
                client: null,
                libraries: [ "audio", "character" ],
                topics: [ "app", "res", "sde" ],
            },
        ],
    });

    const shortLatest = await fetch(`${root}/eve/latest/build`, { headers });

    assert.equal(shortLatest.status, 200);
    assert.deepEqual(await shortLatest.json(), {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: "latest",
        build: "3435006",
        client: "tranquility",
        source: "latest-remote-metadata",
        // No SDE service is wired into this proxy, so the facet is reported as
        // absent rather than omitted: a consumer reads the same shape either way.
        builds: {
            resources: "3435006",
            // This proxy is built on a stub index rather than CjsToolIndex, so
            // no policy ran and there is nothing to attribute. Null is the
            // honest answer: "nobody said", not "newest observed".
            resourcesReason: null,
            observedLatest: null,
            sde: null,
            sdeReason: "no-sde-service",
        },
    });

    const shortRes = await fetch(`${root}/eve/latest/res`, { headers });

    assert.equal(shortRes.status, 200);
    assert.deepEqual(await shortRes.json(), {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: "latest",
        build: "3435006",
        client: "tranquility",
        source: "latest-remote-metadata",
        topic: "res",
        logicalRoot: "res:/",
        resourcePathTemplate: "/eve/3435006/res/{path}",
    });

    const shortResource = await fetch(
        `${root}/eve/3435006/res/dx9/model/ship/short.gr2`,
        { headers },
    );

    assert.equal(shortResource.status, 200);
    assert.equal(await shortResource.text(), "short-resource");
    assert.equal(shortResource.headers.get("x-carbon-target"), "eve");
    assert.equal(shortResource.headers.get("x-carbon-logical-path"), "res:/dx9/model/ship/short.gr2");
    assert.equal(
        shortResource.headers.get("cache-control"),
        "public, max-age=31536000, immutable",
    );
    assert.equal(shortResource.headers.get("etag"), '"0123456789abcdef0123456789abcdef"');

    const repeatedResource = await fetch(
        `${root}/eve/3435006/res/dx9/model/ship/short.gr2`,
        { headers },
    );

    assert.equal(repeatedResource.status, 200);
    assert.equal(await repeatedResource.text(), "short-resource");
    assert.equal(openTargetCount, 1);

    const source = { provider: "ccp", build: "3435006" };
    const resolved = await fetch(`${root}/v1/resources/resolve`, {
        method: "POST",
        headers,
        body: JSON.stringify({ source, logicalPath: resolution.logicalPath }),
    });

    assert.equal(resolved.status, 200);
    assert.deepEqual(await resolved.json(), resolution);

    const friendlyBuild = await fetch(`${root}/v1/resources/resolve`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            source: { provider: "ccp", build: "latest" },
            logicalPath: resolution.logicalPath,
        }),
    });

    assert.equal(friendlyBuild.status, 400);
    assert.match((await friendlyBuild.json()).error, /exact numeric build/u);

    const fetched = await fetch(`${root}/v1/resources/fetch`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            source,
            logicalPath: resolution.logicalPath,
            options: { refresh: false },
        }),
    });

    assert.equal(fetched.status, 200);
    assert.deepEqual(await fetched.json(), {
        resolution,
        byteLength: 42,
        cacheHit: true,
        cachePath: "C:\\cache\\ResFiles\\aa\\content",
    });
});

test("serves `netease` SDE queries from the explicit EVE fallback identity", async context =>
{
    const source = {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        build: "3435006",
        Table(name)
        {
            assert.equal(name, "groups");

            return {
                name,
                async Count()
                {
                    return 2;
                },
                async Find(field, value, options)
                {
                    assert.equal(field, "categoryID");
                    assert.equal(value, "6");
                    assert.deepEqual(options, {
                        limit: "500",
                        offset: undefined,
                        contains: false,
                    });

                    return [ {
                        table: "groups",
                        id: "25",
                        payload: { name: { en: "Frigate" }, categoryID: 6 },
                    } ];
                },
            };
        },
    };
    const proxy = new CjsToolHttpProxy({
        sde: {
            async OpenTarget(target, build)
            {
                assert.equal(target, "netease");
                assert.equal(build, "latest");

                return source;
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const response = await fetch(
        `http://127.0.0.1:${server.address().port}`
        + "/netease/latest/sde/groups?field=categoryID&limit=500&value=6",
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.target, "eve");
    assert.equal(body.provider, "ccp");
    assert.equal(body.build, "3435006");
    assert.equal(body.table, "groups");
    assert.equal(body.items[0].payload.name.en, "Frigate");
    assert.equal(response.headers.get("x-carbon-answer"), "sde");
    assert.equal(response.headers.get("x-carbon-target"), "eve");
    assert.equal(response.headers.get("x-carbon-provider"), "ccp");
    assert.equal(response.headers.get("x-carbon-build"), "3435006");
});

test("serves the shared browser shader overlay through `netease` resource endpoints", async context =>
{
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tools-core-proxy-overlay-"));
    const sourceDirectory = path.join(directory, "source");
    const overlayStore = new CjsToolIndexOverlayStore(path.join(directory, "data.local"));
    const shaderPath = "graphics/effect.gles2/test.sm_hi";
    const shaderBytes = Buffer.from("legacy-gles");

    context.after(async () => fs.rm(directory, { recursive: true, force: true }));
    await fs.mkdir(path.join(sourceDirectory, "shaders"), { recursive: true });
    await fs.writeFile(path.join(sourceDirectory, "shaders", "test.sm_hi"), shaderBytes);
    await overlayStore.Import({
        target: "eve",
        game: "Eve",
        provider: "ccp",
        name: "legacy-gles",
        mode: "fallback",
        builds: [ "*" ],
        sourceDirectory,
        entries: [ {
            logicalPath: `res:/${shaderPath}`,
            location: "shaders/test.sm_hi",
        } ],
    });

    const targets = new CjsToolTargetRegistry([ {
        id: "eve",
        game: "Eve",
        provider: "ccp",
        client: null,
        libraries: [],
        topics: [ "app", "res" ],
    }, {
        id: "netease",
        game: "Eve",
        provider: "netease",
        client: null,
        libraries: [],
        topics: [ "app", "res" ],
        overlaySources: [ {
            target: "eve",
            names: [ "legacy-gles" ],
        } ],
    } ]);
    const profiles = new CjsToolIndexTargetProfileRegistry([ {
        target: "netease",
        game: "Eve",
        provider: "netease",
        defaultBuildRef: "latest",
        remote: {
            metadataBaseUrl: "https://metadata.test",
            indexBaseUrl: "https://indexes.test",
            appBaseUrl: "https://app.test",
            resBaseUrl: "https://res.test",
        },
        clients: {},
    } ]);
    const responses = {
        "https://indexes.test/eveonline_88.txt": [
            "app:/resfileindex.txt",
            "aa/main",
            "",
            "",
            "",
            "",
        ].join(","),
        "https://app.test/aa/main": "",
    };
    const indexes = new CjsToolIndex({
        targets,
        profiles,
        overlays: overlayStore,
        cache: null,
        fetch: async url =>
        {
            if (!(url in responses)) return { ok: false, status: 404 };

            const bytes = Buffer.from(responses[url]);

            return {
                ok: true,
                status: 200,
                async arrayBuffer()
                {
                    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
                },
            };
        },
    });
    const server = new CjsToolHttpProxy({ indexes }).CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const response = await fetch(
        `http://127.0.0.1:${server.address().port}/netease/88/res/${shaderPath}`,
    );

    assert.equal(response.status, 200);
    assert.equal(await response.text(), "legacy-gles");
    assert.equal(response.headers.get("x-carbon-target"), "netease");
    assert.equal(response.headers.get("x-carbon-provider"), "ccp");
    assert.equal(response.headers.get("x-carbon-build"), "88");
    assert.equal(response.headers.get("x-carbon-overlay"), "legacy-gles");
    assert.equal(response.headers.get("x-carbon-storage-kind"), "persistent-overlay");

    // The build's resource index lists the overlay's file, so a client can
    // discover it, and is revalidated rather than cached as immutable.
    const indexUrl = `http://127.0.0.1:${server.address().port}/netease/88/app/resfileindex.txt`;
    const index = await fetch(indexUrl);
    const etag = index.headers.get("etag");

    assert.equal(index.status, 200);
    assert.match(await index.text(), /^res:\/graphics\/effect\.gles2\/test\.sm_hi,/mu);
    assert.equal(index.headers.get("cache-control"), "no-cache");
    assert.equal(index.headers.get("x-carbon-storage-kind"), "composed-index");
    assert.equal(index.headers.get("x-carbon-resfile"), null);
    assert.equal((await fetch(indexUrl, { headers: { "if-none-match": etag } })).status, 304);
});

test("redirects a build-shaped resource to its immutable content address", async context =>
{
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tools-core-proxy-addressed-"));
    const sourceDirectory = path.join(directory, "source");
    const overlayStore = new CjsToolIndexOverlayStore(path.join(directory, "data.local"));
    const shaderPath = "graphics/effect.webgl2/test.sm_hi";
    const bytes = Buffer.from("translated-payload");

    context.after(async () => fs.rm(directory, { recursive: true, force: true }));
    await fs.mkdir(sourceDirectory, { recursive: true });
    await fs.writeFile(path.join(sourceDirectory, "test.sm_hi"), bytes);
    await overlayStore.Import({
        target: "eve",
        game: "Eve",
        provider: "ccp",
        name: "webgl2",
        mode: "override",
        builds: [ "*" ],
        sourceDirectory,
        entries: [ { logicalPath: `res:/${shaderPath}`, location: "test.sm_hi" } ],
    });

    const address = resFileAddress(
        `res:/${shaderPath}`,
        createHash("md5").update(bytes).digest("hex"),
    );
    const targets = new CjsToolTargetRegistry([ {
        id: "eve",
        game: "Eve",
        provider: "ccp",
        client: null,
        libraries: [],
        topics: [ "app", "res" ],
    } ]);
    const profiles = new CjsToolIndexTargetProfileRegistry([ {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        defaultBuildRef: "latest",
        remote: {
            metadataBaseUrl: "https://metadata.test",
            indexBaseUrl: "https://indexes.test",
            appBaseUrl: "https://app.test",
            resBaseUrl: "https://res.test",
        },
        clients: {},
    } ]);
    const responses = {
        "https://indexes.test/eveonline_88.txt": "app:/resfileindex.txt,aa/main,,,,",
        "https://app.test/aa/main": "",
    };
    const indexes = new CjsToolIndex({
        targets,
        profiles,
        overlays: overlayStore,
        cache: null,
        fetch: async url =>
        {
            if (!(url in responses)) return { ok: false, status: 404 };

            const body = Buffer.from(responses[url]);

            return {
                ok: true,
                status: 200,
                async arrayBuffer()
                {
                    return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
                },
            };
        },
    });
    const server = new CjsToolHttpProxy({ indexes, addressedRedirects: true }).CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const origin = `http://127.0.0.1:${server.address().port}`;
    const redirected = await fetch(`${origin}/eve/88/res/${shaderPath}`, { redirect: "manual" });

    // fetch always advertises gzip, so it is sent to the compressed address
    // (ae928b0); ?gzip=false is the escape hatch back to the raw one.
    assert.equal(redirected.status, 302);
    assert.equal(redirected.headers.get("location"), `/resfiles/${address}.gz`);
    assert.equal(redirected.headers.get("vary"), "accept-encoding, range");
    assert.equal(redirected.headers.get("x-carbon-resfile"), address);
    const raw = await fetch(`${origin}/eve/88/res/${shaderPath}?gzip=false`, { redirect: "manual" });
    assert.equal(raw.headers.get("location"), `/resfiles/${address}`);

    // The redirect is followed to bytes, and THAT url is the immutable one. A
    // build-shaped url cannot be: `/eve/88/...` means something else after a
    // patch, which is why it only ever gets a short life.
    const payload = await fetch(`${origin}/resfiles/${address}`);

    assert.equal(payload.status, 200);
    assert.equal(await payload.text(), "translated-payload");
    assert.equal(payload.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(payload.headers.get("x-carbon-artifact-kind"), "hash-safe");

    // Same store either way: a payload is named by its contents, so which index
    // declared it does not change where it lives.
    assert.equal((await fetch(`${origin}/appfiles/${address}`)).status, 200);

    // A shard that does not match the address it contains would make one payload
    // reachable at 256 urls, each caching separately.
    assert.equal((await fetch(`${origin}/resfiles/zz/${address.slice(3)}`)).status, 404);

    // Without the redirect enabled the bytes are served as before, and the
    // address is still advertised so a caller can adopt it.
    const direct = new CjsToolHttpProxy({ indexes }).CreateServer();

    await new Promise((resolve, reject) =>
    {
        direct.once("error", reject);
        direct.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => direct.close(resolve)));

    const served = await fetch(
        `http://127.0.0.1:${direct.address().port}/eve/88/res/${shaderPath}`,
        { redirect: "manual" },
    );

    assert.equal(served.status, 200);
    assert.equal(await served.text(), "translated-payload");
    assert.equal(served.headers.get("x-carbon-resfile"), address);
});

test("service launcher emits an unauthenticated loopback bootstrap record", async context =>
{
    const executable = fileURLToPath(new URL("../bin/cjs-tools-service.js", import.meta.url));
    const cacheDirectory = path.join(os.tmpdir(), "cjs-tools-service-test");
    const dataDirectory = path.join(os.tmpdir(), "cjs-tools-service-data-test");
    const child = spawn(process.execPath, [
        executable,
        "--cache",
        cacheDirectory,
        "--data",
        dataDirectory,
        // Point --env at a path that cannot exist, and blank the variable it
        // would have set. Without both, this test reports whichever
        // capabilities the DEVELOPER's .env happens to configure: it passes on
        // a machine with no EVE client id and fails on one that has logged in,
        // which is the worst kind of failure to debug.
        "--env",
        path.join(os.tmpdir(), "cjs-tools-service-no-such.env"),
        // Port zero: this test only reads the bootstrap record, and the fixed
        // default would collide with a service the developer is already running.
        "--port",
        "0",
    ], {
        stdio: [ "ignore", "pipe", "pipe" ],
        env: { ...process.env, CJS_ESI_CLIENT_ID: "" },
    });
    const lines = readline.createInterface({ input: child.stdout });

    context.after(() =>
    {
        lines.close();

        if (child.exitCode === null)
        {
            child.kill("SIGTERM");
        }
    });

    const [ line ] = await once(lines, "line");
    const bootstrap = JSON.parse(line);

    assert.equal(bootstrap.schema, "carbon.tools-service.bootstrap");
    assert.equal(bootstrap.protocol, "carbon.tools");
    assert.equal(bootstrap.protocolVersion, 1);
    assert.equal(bootstrap.host, "127.0.0.1");
    assert.equal(Object.hasOwn(bootstrap, "token"), false);
    assert.equal(bootstrap.cacheDirectory, path.resolve(cacheDirectory));
    assert.equal(bootstrap.dataDirectory, path.resolve(dataDirectory));
    assert.equal(bootstrap.sofLoadMode, "lazy");
    assert.deepEqual(bootstrap.capabilities, {
        resources: true,
        audio: true,
        sde: true,
        dna: true,
        skin: true,
        skinr: true,
        skinrStore: false,
        // True unauthenticated for the same reason identity is: `/markets/prices`
        // needs no scope, so the PLEX reference answers on a server nobody has
        // signed in on. It read `false` while the rate was built only alongside
        // an ESI login, which is why the live hub lost both its ISK and PLEX
        // figures while a developer with a token saw them fine.
        plexRate: true,
        // Tokenless for the same reason: /markets/{region}/orders is public, so a
        // service nobody has signed in on still answers prices.
        market: true,
        // True even unauthenticated, and that is the point of this line: the
        // routes public identity reads need no scope, so a server nobody has
        // signed in on still answers who a character is. It read `false` while
        // the service built identity only alongside an ESI login, which is how
        // the live site showed UNKNOWN CAPSULEER for everybody.
        identity: true,
        weapons: true,
        icons: true,
        map: true,
        dogma: true,
        industry: true,
        fitting: true,
        skills: true,
        sofCatalog: true,
        auth: false,
    });

    const health = await fetch(`http://${bootstrap.host}:${bootstrap.port}/v1/health`);

    assert.equal(health.status, 200);

    const exit = once(child, "exit");

    child.kill("SIGTERM");
    await exit;
});

test("retains an exact resource source until the latest build changes", async context =>
{
    let currentBuild = "77";
    const openedBuilds = [];
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async ResolveTargetBuild(target, build)
            {
                assert.equal(target, "eve");
                assert.equal(build, "latest");

                return {
                    target,
                    game: "Eve",
                    provider: "ccp",
                    buildRef: "latest",
                    build: currentBuild,
                    client: "tranquility",
                    source: "latest-remote-metadata",
                };
            },
            async OpenTarget(target, build, options)
            {
                assert.equal(target, "eve");
                assert.deepEqual(options, { client: "tranquility" });
                openedBuilds.push(build);

                return {
                    target,
                    game: "Eve",
                    provider: "ccp",
                    build,
                    async Fetch(logicalPath)
                    {
                        return {
                            resolution: {
                                target,
                                game: "Eve",
                                provider: "ccp",
                                build,
                                logicalPath,
                                record: {
                                    checksum: build.padStart(32, "0"),
                                },
                            },
                            bytes: new TextEncoder().encode(build),
                        };
                    },
                };
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}/eve/latest/res/test.bin`;

    const first = await fetch(root);
    const firstEtag = first.headers.get("etag");

    assert.equal(await first.text(), "77");
    assert.equal(first.headers.get("cache-control"), "public, max-age=300, must-revalidate");
    assert.equal(firstEtag, '"00000000000000000000000000000077"');

    const unchanged = await fetch(root, {
        headers: { "if-none-match": firstEtag },
    });

    assert.equal(unchanged.status, 304);
    assert.deepEqual(openedBuilds, [ "77" ]);

    currentBuild = "78";

    const changed = await fetch(root, {
        headers: { "if-none-match": firstEtag },
    });

    assert.equal(changed.status, 200);
    assert.equal(await changed.text(), "78");
    assert.equal(changed.headers.get("etag"), '"00000000000000000000000000000078"');
    assert.deepEqual(openedBuilds, [ "77", "78" ]);
});

test("serves a Black resource as parsed JSON through ?format=json", async context =>
{
    let hullBytes = await fs.readFile(path.join(FixtureDirectory, "fixtures", "synthetic_hull.black"));
    const hullPath = "res:/dx9/model/spaceobjectfactory/hulls/ab1_t1.black";
    const otherPath = "res:/dx9/model/spaceobjectfactory/hulls/ab1_t1.red";
    let openTargetCount = 0;
    const proxy = new CjsToolHttpProxy({
        indexes: {
            async Open()
            {
                throw new Error("Open was not expected");
            },
            async ResolveTargetBuild(target, build)
            {
                assert.equal(target, "eve");
                assert.equal(build, "3435006");

                return {
                    target: "eve",
                    game: "Eve",
                    provider: "ccp",
                    buildRef: "3435006",
                    build: "3435006",
                    client: null,
                    source: "exact",
                };
            },
            async OpenTarget(target, build, options)
            {
                assert.equal(target, "eve");
                assert.equal(build, "3435006");
                assert.deepEqual(options, { client: undefined });
                openTargetCount++;

                return {
                    async Fetch(logicalPath)
                    {
                        assert.ok([ hullPath, otherPath ].includes(logicalPath));

                        return {
                            resolution: {
                                target: "eve",
                                game: "Eve",
                                provider: "ccp",
                                build: "3435006",
                                logicalPath,
                            },
                            // A source's fetch gives a standalone ArrayBuffer (CjsToolIndexFetchResult.bytes).
                            bytes: logicalPath === hullPath
                                ? hullBytes.buffer.slice(hullBytes.byteOffset, hullBytes.byteOffset + hullBytes.byteLength)
                                : new TextEncoder().encode("red-bytes").buffer,
                        };
                    },
                };
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}`;

    const json = await fetch(`${root}/eve/3435006/res/dx9/model/spaceobjectfactory/hulls/ab1_t1.black?format=json`);

    assert.equal(json.status, 200);
    assert.equal(json.headers.get("content-type"), "application/json; charset=utf-8");

    // The worker's body is the one the service's own thread made, byte for byte.
    const body = Buffer.from(await json.arrayBuffer());
    const expected = Buffer.from(`${JSON.stringify(CjsToolBlack.readJson(hullBytes))}\n`);

    assert.ok(body.equals(expected));
    assert.equal(Number(json.headers.get("content-length")), expected.byteLength);

    const payload = JSON.parse(body.toString("utf8"));

    assert.equal(payload.object._type, "EveSOFDataHull");
    assert.ok(payload.object.locatorSets.some(set => set.name === "damage"));

    // The service's own thread never decodes it: with its reader refusing, the answer is the same.
    const refusing = context.mock.method(CjsToolBlack, "readJson", () => { throw new Error("read on the service's thread"); });
    const offThread = await fetch(`${root}/eve/3435006/res/dx9/model/spaceobjectfactory/hulls/ab1_t1.black?format=json`);

    assert.equal(offThread.status, 200);
    assert.ok(Buffer.from(await offThread.arrayBuffer()).equals(expected));
    refusing.mock.restore();

    const bytes = await fetch(`${root}/eve/3435006/res/dx9/model/spaceobjectfactory/hulls/ab1_t1.black`);

    assert.equal(bytes.status, 200);
    assert.equal(bytes.headers.get("content-type"), "application/octet-stream");
    assert.equal(Number(bytes.headers.get("content-length")), hullBytes.byteLength);
    assert.equal(openTargetCount, 1);

    const unsupportedFormat = await fetch(
        `${root}/eve/3435006/res/dx9/model/spaceobjectfactory/hulls/ab1_t1.black?format=xml`,
    );

    assert.equal(unsupportedFormat.status, 400);

    const unsupportedResource = await fetch(
        `${root}/eve/3435006/res/dx9/model/spaceobjectfactory/hulls/ab1_t1.red?format=json`,
    );

    assert.equal(unsupportedResource.status, 415);

    // A Black file naming a class this runtime does not register answers with the reader's message.
    const unknownBytes = Buffer.from(hullBytes);

    unknownBytes.write("EveSOFDataGone", unknownBytes.indexOf("EveSOFDataHull"), "latin1");
    hullBytes = unknownBytes;

    const unknownClass = await fetch(`${root}/eve/3435006/res/dx9/model/spaceobjectfactory/hulls/ab1_t1.black?format=json`);

    assert.equal(unknownClass.status, 422);
    assert.match((await unknownClass.json()).error, /Failed to create an instance of EveSOFDataGone$/u);
});


test("resolves a build reference into one exact build per data facet", async context =>
{
    // The client build and the SDE build are deliberately
    // different here: that gap is the whole point of the facet map, and a
    // fixture where they agree would pass no matter which one the code read.
    const clientBuild = "3466501";
    const sdeBuild = "3458726";
    const sdeRequests = [];
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async ResolveTargetBuild(target, build)
            {
                return {
                    target,
                    game: "Eve",
                    provider: "ccp",
                    buildRef: build,
                    build: build === "latest" ? clientBuild : build,
                    client: "tranquility",
                    source: build === "latest" ? "latest-remote-metadata" : "exact",
                };
            },
        },
        sde: {
            async OpenTarget()
            {
                throw new Error("The build route must not open an SDE");
            },
            async ResolveTargetBuild(target, build)
            {
                sdeRequests.push(build);

                return {
                    target,
                    game: "Eve",
                    provider: "ccp",
                    build: build === "latest" ? sdeBuild : build,
                };
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}`;

    assert.deepEqual(await (await fetch(`${root}/eve/latest/build`)).json(), {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: "latest",
        build: clientBuild,
        client: "tranquility",
        source: "latest-remote-metadata",
        builds: {
            resources: clientBuild,
            resourcesReason: null,
            observedLatest: null,
            sde: sdeBuild,
            sdeReason: null,
        },
    });

    // A pinned build is asked of both facets, not special-cased. Whether an
    // SDE exists for that exact build is not this route's question: the SDE
    // repository answers a build with no SDE of its own from the newest
    // available one, and its response names the build that answered.
    assert.deepEqual(await (await fetch(`${root}/eve/${clientBuild}/build`)).json(), {
        target: "eve",
        game: "Eve",
        provider: "ccp",
        buildRef: clientBuild,
        build: clientBuild,
        client: "tranquility",
        source: "exact",
        builds: {
            resources: clientBuild,
            resourcesReason: null,
            observedLatest: null,
            sde: clientBuild,
            sdeReason: null,
        },
    });

    assert.deepEqual(sdeRequests, [ "latest", clientBuild ]);
});

test("never pairs an SDE build newer than the resource build", async context =>
{
    // The SDE channel usually trails the client build. It does not have to, and
    // this is the direction that breaks: an SDE from ahead names types whose
    // resources do not exist yet, so a lookup resolves and the model 404s.
    const clientBuild = "3466501";
    const aheadSdeBuild = "3470000";
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async ResolveTargetBuild(target, build)
            {
                return {
                    target,
                    game: "Eve",
                    provider: "ccp",
                    buildRef: build,
                    build: build === "latest" ? clientBuild : build,
                    client: "tranquility",
                    source: "latest-remote-metadata",
                };
            },
        },
        sde: {
            async OpenTarget()
            {
                throw new Error("The build route must not open an SDE");
            },
            async ResolveTargetBuild()
            {
                return { game: "Eve", provider: "ccp", build: aheadSdeBuild };
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}`;

    // Clamped to the resource build, which is also the fallback instruction:
    // asking the SDE repository for that build means "the SDE at or below
    // it", and it trails to the newest prepared one when there is none.
    assert.deepEqual((await (await fetch(`${root}/eve/latest/build`)).json()).builds, {
        resources: clientBuild,
        resourcesReason: null,
        observedLatest: null,
        sde: clientBuild,
        // Named rather than left to be inferred from two equal numbers.
        sdeReason: "clamped-to-resources",
    });

    // A pinned build is a ceiling for the same reason.
    assert.deepEqual((await (await fetch(`${root}/eve/3440000/build`)).json()).builds, {
        resources: "3440000",
        resourcesReason: null,
        observedLatest: null,
        sde: "3440000",
        sdeReason: "clamped-to-resources",
    });
});

test("still answers the resource facet when the SDE channel is unreachable", async context =>
{
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async ResolveTargetBuild(target, build)
            {
                return {
                    target,
                    game: "Eve",
                    provider: "ccp",
                    buildRef: build,
                    build: "3466501",
                    client: "tranquility",
                    source: "latest-remote-metadata",
                };
            },
        },
        sde: {
            async OpenTarget()
            {
                throw new Error("The build route must not open an SDE");
            },
            async ResolveTargetBuild()
            {
                throw new Error("SDE channel unreachable and nothing prepared");
            },
        },
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const response = await fetch(
        `http://127.0.0.1:${server.address().port}/eve/latest/build`,
    );

    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).builds, {
        resources: "3466501",
        resourcesReason: null,
        observedLatest: null,
        sde: null,
        // "Unreachable" is not "nothing prepared", and neither is "no SDE
        // service". All three were one indistinguishable null before.
        sdeReason: "unavailable",
        sdeError: "SDE channel unreachable and nothing prepared",
    });
});

test("describes a target and its clients, always as an array", async context =>
{
    const calls = [];
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async DescribeTarget(target)
            {
                calls.push(target);

                if (target === "nobody")
                {
                    const error = new TypeError(`Unknown target "${target}"`);

                    error.code = "CJS_TOOL_TARGET_UNKNOWN";
                    throw error;
                }

                return {
                    target,
                    provider: "serenity",
                    game: "Eve",
                    clients: [ { id: "serenity", token: null, build: "3466054", error: null } ]
                };
            }
        }
    });
    const server = proxy.CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const root = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${root}/serenity/metadata`);

    assert.equal(response.status, 200);

    const body = await response.json();

    // A single-client target still answers with an array. Collapsing it to a
    // bare object would make every caller handle two shapes, and the one-client
    // case - serenity and infinity - is the common one.
    assert.equal(body.target, "serenity");
    assert.ok(Array.isArray(body.clients));
    assert.equal(body.clients.length, 1);
    assert.equal(body.clients[0].build, "3466054");
    assert.deepEqual(calls, [ "serenity" ]);

    // An unknown target is the caller's mistake, not a fault here.
    const missing = await fetch(`${root}/nobody/metadata`);

    assert.equal(missing.status, 404);
});

test("a /resfiles/ miss an open index knows is downloaded and served; otherwise it is a 404", async context =>
{
    const bytes = Buffer.from("cold-payload");
    const known = resFileAddress("res:/cold/known.dds", createHash("md5").update(bytes).digest("hex"));
    const unknown = resFileAddress("res:/cold/unknown.dds", createHash("md5").update(Buffer.from("other")).digest("hex"));
    const stored = new Map();
    const fetched = [];
    const source = {
        target: "eve",
        Match()
        {
            return [];
        },
        indexes: {
            FindByLocation(location)
            {
                return location === known ? { logicalPath: "res:/cold/known.dds", indexName: "main" } : null;
            },
        },
        async Fetch(logicalPath, options)
        {
            fetched.push({ logicalPath, options });
            if (logicalPath === "res:/cold/known.dds") stored.set(known, bytes);

            return { bytes, resolution: { target: "eve", game: "Eve", provider: "ccp", build: "88", logicalPath, record: { location: known } } };
        },
    };
    const indexes = {
        async Open()
        {
            return source;
        },
        ListTargets()
        {
            return [ { id: "eve" } ];
        },
        async ResolveTargetBuild()
        {
            return { target: "eve", build: "88" };
        },
        async OpenTarget()
        {
            return source;
        },
        async ReadPayloadByAddress(address)
        {
            return stored.has(address) ? { bytes: stored.get(address), store: "cache" } : null;
        },
    };
    const server = new CjsToolHttpProxy({ indexes }).CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const origin = `http://127.0.0.1:${server.address().port}`;

    // No index is open yet, so nothing knows the address and none is opened for it.
    assert.equal((await fetch(`${origin}/resfiles/${known}`)).status, 404);
    assert.equal(fetched.length, 0);

    // A path request opens the build's index, as a browser's first request does.
    assert.equal((await fetch(`${origin}/eve/88/res/cold/other.dds`)).status, 200);
    fetched.length = 0;

    const cold = await fetch(`${origin}/resfiles/${known}`);

    assert.equal(cold.status, 200);
    assert.equal(await cold.text(), "cold-payload");
    assert.equal(cold.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.deepEqual(fetched, [ { logicalPath: "res:/cold/known.dds", options: { indexName: "main" } } ]);

    // Now stored, so a second request is served without another download.
    assert.equal((await fetch(`${origin}/resfiles/${known}`)).status, 200);
    assert.equal(fetched.length, 1);

    assert.equal((await fetch(`${origin}/resfiles/${unknown}`)).status, 404);
    assert.equal(fetched.length, 1, "an address no open index knows downloads nothing");
});

test("a source that refuses a download answers 502 with its status; one it lacks answers 404", async context =>
{
    const source = {
        target: "eve",
        Match()
        {
            return [];
        },
        async Fetch(logicalPath)
        {
            const status = logicalPath === "res:/cdn/refused.dds" ? 403 : 404;

            assertOkResponse({ ok: false, status }, `https://cdn.test/${logicalPath}`);
        },
    };
    const indexes = {
        async Open()
        {
            return source;
        },
        ListTargets()
        {
            return [ { id: "eve" } ];
        },
        async ResolveTargetBuild()
        {
            return { target: "eve", build: "88" };
        },
        async OpenTarget()
        {
            return source;
        },
    };
    const server = new CjsToolHttpProxy({ indexes }).CreateServer();

    await new Promise((resolve, reject) =>
    {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(() => new Promise(resolve => server.close(resolve)));

    const origin = `http://127.0.0.1:${server.address().port}`;
    const refused = await fetch(`${origin}/eve/88/res/cdn/refused.dds`);

    assert.equal(refused.status, 502);
    assert.match((await refused.json()).error, /: 403$/u);

    const missing = await fetch(`${origin}/eve/88/res/cdn/missing.dds`);

    assert.equal(missing.status, 404);
    assert.match((await missing.json()).error, /: 404$/u);
});
