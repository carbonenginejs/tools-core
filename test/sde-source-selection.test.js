import "../test-support/isolated-roots.js";

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CjsToolHttpProxy } from "../src/proxy/CjsToolHttpProxy.js";
import { CjsToolSdeDatabase, CjsToolSdeRepository } from "../src/sde/index.js";
import { CjsToolCache } from "../src/cache/index.js";

/** Content differs per publisher so a test can tell which file answered. */
function TablesFor(provider)
{
    return {
        skins: {
            11542: { internalName: `${provider} skin`, types: [ 12015 ] }
        }
    };
}

function CreateCache()
{
    return new CjsToolCache(fs.mkdtempSync(path.join(os.tmpdir(), "cjs-sde-select-")));
}

/** Writes one prepared SDE where the repository looks for it. */
async function PrepareExport(cache, { target = "eve", provider = "ccp", build, ...metadata })
{
    const databasePath = cache.GetCustomPath({
        target,
        game: "Eve",
        provider,
        build,
        name: "sde",
        version: "v1",
        extension: "sqlite"
    });
    const database = await CjsToolSdeDatabase.create(databasePath);

    await database.ImportTables(TablesFor(target), { target, build, provider, ...metadata });
    await database.Close();

    return databasePath;
}

/** An archive that fails loudly: no test here may reach a remote channel. */
function CreateUnreachableArchive()
{
    return {
        async ResolveLatest()
        {
            throw new Error("official channel unreachable");
        },
        async PrepareDatabase()
        {
            throw new Error("official archive must not be prepared for this target");
        }
    };
}

test("a target with its own prepared SDE is answered from it, not the borrowed one", async () =>
{
    const cache = CreateCache();

    await PrepareExport(cache, { target: "infinity", provider: "netease", build: 3466057 });

    const repository = new CjsToolSdeRepository({ cache, archive: CreateUnreachableArchive() });
    const resolution = await repository.ResolveTargetBuild("infinity", "latest");

    assert.equal(resolution.target, "infinity");
    assert.equal(resolution.provider, "netease");
    assert.equal(resolution.build, "3466057");
    assert.equal(resolution.source, "prepared-export");
    assert.equal(resolution.borrowedFrom, null);

    const source = await repository.OpenTarget("infinity", "latest");
    const row = await source.Table("skins").Get("11542");

    assert.equal(row.payload.internalName, "infinity skin");

    await repository.Close();
});

test("a generated SDE is matched exactly and never trails to another build", async () =>
{
    const cache = CreateCache();

    await PrepareExport(cache, { target: "infinity", provider: "netease", build: 3466057 });
    await PrepareExport(cache, { target: "infinity", provider: "netease", build: 3400000 });

    const repository = new CjsToolSdeRepository({ cache, archive: CreateUnreachableArchive() });

    // The build that exists answers for itself.
    const exact = await repository.ResolveTargetBuild("infinity", 3400000);

    assert.equal(exact.build, "3400000");
    assert.equal(exact.source, "prepared-export");

    // A build that does not exist is not answered by a neighbouring generated
    // SDE. A generated SDE is built from one build's own inputs, so trailing
    // would pair it with resources it was never generated from.
    //
    // It is no longer answered by a borrow either: this target declares no
    // `topicSources`, so there is nobody to fall through to. Content flows from
    // Tranquility to the zh-primary targets and not back, and each carries SKINs
    // Tranquility never receives — EVE's SDE is a different answer, not a
    // stand-in for one not yet generated.
    //
    // A pinned build still resolves — resolving a reference and having an
    // an SDE are different questions — but it now resolves to the target
    // itself rather than to EVE, and carries no `borrowedFrom`. The absence is
    // reported when it is opened, which is where it can be true.
    const missing = await repository.ResolveTargetBuild("infinity", 3450000);

    assert.equal(missing.target, "infinity");
    assert.equal(missing.provider, "netease");
    assert.equal(missing.borrowedFrom, null);
    assert.notEqual(missing.source, "prepared-export");
    await assert.rejects(() => repository.OpenTarget("infinity", 3450000));
});

/*
 * This replaces "a target with no SDE of its own still borrows, and says
 * so", which asserted the opposite. The open question that test was written
 * around — borrow, or fail and ask for the SDE to be generated — has been
 * decided against borrowing, on evidence rather than preference:
 *
 *   - Infinity has a different map and different game mechanics from both
 *     Serenity and Tranquility, so it is not a variant that EVE's data
 *     describes.
 *   - SKINs flow from Tranquility to the zh-primary targets and never back, and
 *     each of them carries SKINs Tranquility does not have. So EVE's SDE is
 *     not an approximation of theirs; it is wrong in the direction that matters
 *     most to anything reading a catalogue.
 *   - Borrowing is legible in `borrowedFrom` to a caller who thinks to look. A
 *     public page has no such field, and would present EVE's catalogue under a
 *     zh-primary name with nothing on screen saying so.
 *
 * The borrow mechanism itself is untouched and still exercised wherever a
 * target declares `topicSources`; these two simply no longer declare any.
 */
test("a target with no SDE of its own is refused, not answered from another's", async () =>
{
    const cache = CreateCache();

    await PrepareExport(cache, { provider: "ccp", build: 3466501 });

    const repository = new CjsToolSdeRepository({
        cache,
        archive: {
            async ResolveLatest()
            {
                return { build: "3466501", releaseDate: null, source: "exact-build" };
            },
            async PrepareDatabase()
            {
                throw new Error("already prepared");
            }
        }
    });

    // Neither is answered from the EVE SDE. They resolve a build — see the
    // defect note at the foot of this file — but opening refuses, because
    // `#Open` will not prepare a target that has no channel of its own.
    for (const target of [ "serenity", "infinity" ])
    {
        await assert.rejects(() => repository.OpenTarget(target, "latest"));
    }

    // The EVE SDE is untouched and still answers for EVE.
    const eve = await repository.OpenTarget("eve", "latest");

    assert.equal((await eve.Table("skins").Get("11542")).payload.internalName, "eve skin");

    await repository.Close();
});

test("the official target is unaffected and still reports no borrowing", async () =>
{
    const cache = CreateCache();

    await PrepareExport(cache, { provider: "ccp", build: 3466501 });

    const repository = new CjsToolSdeRepository({
        cache,
        archive: {
            async ResolveLatest()
            {
                return { build: "3466501", releaseDate: null, source: "exact-build" };
            },
            async PrepareDatabase()
            {
                throw new Error("already prepared");
            }
        }
    });
    const resolution = await repository.ResolveTargetBuild("eve", "latest");

    assert.equal(resolution.target, "eve");
    assert.equal(resolution.provider, "ccp");
    assert.equal(resolution.source, "exact-build");
    assert.equal(resolution.borrowedFrom, null);
});

test("a target with no channel is never auto-prepared from another target's archive", async () =>
{
    const cache = CreateCache();
    const repository = new CjsToolSdeRepository({ cache, archive: CreateUnreachableArchive() });

    // Nothing is prepared for netease, so the request falls through to the
    // declared borrow and fails there against the unreachable remote channel.
    // What must never happen is the EVE archive being written into another
    // path, producing a file whose location claims one target and whose
    // contents are another's.
    await assert.rejects(() => repository.OpenTarget("infinity", 3466057));

    const infinityPath = cache.GetCustomPath({
        target: "infinity",
        game: "Eve",
        provider: "netease",
        build: 3466057,
        name: "sde",
        version: "v1",
        extension: "sqlite"
    });

    assert.equal(fs.existsSync(infinityPath), false);
});

/** An official channel that has published `builds`, and counts what it is asked for. */
function CreateChannel(builds, { prepare = async () => { throw new Error("download failed"); } } = {})
{
    const asked = { published: [], prepared: [] };

    return {
        asked,
        async ResolveLatest()
        {
            return { build: builds.at(-1), releaseDate: "2026-12-16", source: "https://channel.invalid/latest.jsonl" };
        },
        async HasBuild(build)
        {
            asked.published.push(build);
            return builds.includes(build);
        },
        async PrepareDatabase(options)
        {
            asked.prepared.push(options.build);
            return prepare(options);
        }
    };
}

test("with auto-prepare off, a build that is not prepared answers from the newest prepared one at or below it", async () =>
{
    const cache = CreateCache();
    await PrepareExport(cache, { build: 3000 });
    await PrepareExport(cache, { build: 2000 });
    const archive = CreateChannel([ "2000", "3000", "3500" ]);
    const repository = new CjsToolSdeRepository({ cache, archive, autoPrepare: false });

    for (const [ asked, answers ] of [ [ "3500", "3000" ], [ "2999", "2000" ], [ "latest", "3000" ] ])
    {
        const resolution = await repository.ResolveTargetBuild("eve", asked);
        assert.deepEqual([ resolution.build, resolution.source ], [ answers, "newest-prepared-fallback" ], asked);
        assert.equal((await repository.OpenTarget("eve", asked)).build, answers, asked);
    }
    assert.deepEqual(archive.asked, { published: [], prepared: [] }, "nothing is acquired");

    // Below every prepared SDE there is none to answer.
    await assert.rejects(() => repository.OpenTarget("eve", "1000"), error => error.statusCode === 404 && /not prepared/u.test(error.message));
    await repository.Close();
});

test("a pinned build resolves to the SDE that will answer it", async () =>
{
    const cache = CreateCache();
    await PrepareExport(cache, { build: 3000 });
    const archive = CreateChannel([ "3000", "3500" ]);
    const repository = new CjsToolSdeRepository({ cache, archive });
    const resolve = async build => { const { build: answers, source } = await repository.ResolveTargetBuild("eve", build); return [ answers, source ]; };

    assert.deepEqual(await resolve("3000"), [ "3000", "exact-build" ], "prepared");
    assert.deepEqual(await resolve("3500"), [ "3500", "exact-build" ], "published, so its first request prepares it");
    assert.deepEqual(await resolve("4000"), [ "3000", "newest-prepared-fallback" ], "never published");
    assert.equal((await repository.OpenTarget("eve", "4000")).build, "3000");
    assert.deepEqual(archive.asked, { published: [ "3500", "4000", "4000" ], prepared: [] });

    archive.HasBuild = async () => { throw new Error("channel unreachable"); };
    assert.deepEqual(await resolve("3500"), [ "3000", "newest-prepared-fallback" ], "cannot be acquired now");
    await repository.Close();
});

test("the build route names the SDE that answers, and that it is a fallback", async context =>
{
    const cache = CreateCache();
    await PrepareExport(cache, { build: 3000 });
    const proxy = new CjsToolHttpProxy({
        indexes: {
            Open() {},
            async ResolveTargetBuild(target, build)
            {
                return { target, game: "Eve", provider: "ccp", buildRef: build, build, client: "tranquility", source: "exact" };
            }
        },
        sde: new CjsToolSdeRepository({ cache, archive: CreateChannel([ "3000" ]) })
    });
    const server = proxy.CreateServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    context.after(() => new Promise(resolve => server.close(resolve)));
    const builds = async build => (await (await fetch(`http://127.0.0.1:${server.address().port}/eve/${build}/build`)).json()).builds;

    const fallback = await builds("4000");
    assert.deepEqual([ fallback.resources, fallback.sde, fallback.sdeReason ], [ "4000", "3000", "newest-prepared-fallback" ]);
    const exact = await builds("3000");
    assert.deepEqual([ exact.resources, exact.sde, exact.sdeReason ], [ "3000", "3000", "exact-build" ]);
});
