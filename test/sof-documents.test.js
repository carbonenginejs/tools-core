import assert from "node:assert/strict";
import test from "node:test";
import { BlackWriter } from "@carbonenginejs/runtime/blue";
import {
    EveSOFDataFaction,
    EveSOFDataGeneric,
    EveSOFDataHull,
    EveSOFDataHullChild,
    EveSOFDataRace,
} from "@carbonenginejs/runtime/sof";
import { CjsToolSofRepository } from "../src/sof/index.js";

const BASE = "res:/dx9/model/spaceobjectfactory";
const CHILD = "res:/dx9/model/effects/child_fx";
const DNA = "zz1_t1:zzfaction:zzrace";

/** The Black file of one object, as a build ships it. */
function WriteBlack(object)
{
    const chunks = [];
    new BlackWriter().WriteObjectToStream(object, {
        Write(bytes, size)
        {
            chunks.push(Buffer.from(bytes.subarray(0, size)));
            return size;
        },
    });
    return new Uint8Array(Buffer.concat(chunks));
}

/** The records one DNA needs; the hull names one child document by its .red path. */
function CreateRecords()
{
    const child = Object.assign(new EveSOFDataHullChild(), { redFilePath: `${CHILD}.red` });
    const hull = Object.assign(new EveSOFDataHull(), { name: "zz1_t1", geometryResFilePath: "res:/zz1_t1.gr2" });
    hull.children.Append(child);

    return new Map([
        [`${BASE}/generic.black`, new EveSOFDataGeneric()],
        [`${BASE}/hulls/zz1_t1.black`, hull],
        [`${BASE}/factions/zzfaction.black`, Object.assign(new EveSOFDataFaction(), { name: "zzfaction" })],
        [`${BASE}/races/zzrace.black`, Object.assign(new EveSOFDataRace(), { name: "zzrace" })],
    ]);
}

/** One exact build whose child document is named after the build. */
function CreateBuild(build, document)
{
    const records = CreateRecords();

    return {
        target: "eve",
        build,
        records,
        Match()
        {
            return [...records.keys(), `${CHILD}.black`].map(logicalPath => ({ logicalPath }));
        },
        async Fetch(logicalPath)
        {
            assert.equal(logicalPath, `${CHILD}.black`, "a build reads the .black file it holds");
            return { bytes: document };
        },
    };
}

/** Records come as objects; only the inlined document is read through Blue's resMan. */
function CreateRepository()
{
    return new CjsToolSofRepository({ loadObject: async (source, path) => source.records.get(path) });
}

/** The child documents' names in a build's answer. */
const ChildNames = values => values.effectChildren.map(child => child.name);

/** The Black file of an EveChildMesh named "one". */
const ONE = Buffer.from("HvGssQEAAAAYAAAAAwBFdmVDaGlsZE1lc2gAbmFtZQBvbmUAAgAAAAAAAQAAAAYAAAAAAAEAAgA=", "base64");

// First, and on fixed bytes, so that nothing here has loaded the graph classes the document names.
test("a build answers with the document it inlines", { timeout: 30000 }, async () =>
{
    const catalog = await CreateRepository().OpenSource(CreateBuild("9000001", ONE));

    assert.deepEqual(ChildNames(await catalog.BuildValuesAsync(DNA)), [ "one" ]);
    assert.deepEqual(ChildNames(await catalog.BuildExpandedValuesAsync(DNA)), [ "one" ]);
});

test("two builds at once each inline their own document of the same path", { timeout: 30000 }, async () =>
{
    const { EveChildMesh } = await import("@carbonenginejs/runtime/trinity");
    const repository = CreateRepository();
    const catalogs = await Promise.all([ "two", "three" ].map((name, index) =>
        repository.OpenSource(CreateBuild(`900000${index + 2}`, WriteBlack(EveChildMesh.from({ name }))))));

    const answers = await Promise.all([ ...catalogs, ...catalogs ].map(catalog => catalog.BuildValuesAsync(DNA)));

    assert.deepEqual(answers.map(ChildNames), [ [ "two" ], [ "three" ], [ "two" ], [ "three" ] ]);
});
