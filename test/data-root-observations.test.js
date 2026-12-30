import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { CjsToolBuildObservations, POLICY_FILE, REASONS } from "../src/build/index.js";
import { CjsToolCache, DATA_ROOT_VARIABLE } from "../src/cache/index.js";
import { CjsToolIndex } from "../src/indexing/index.js";
import { CjsToolSdeRepository } from "../src/sde/index.js";

// Keep even a misdirected write inside the fixture.
function Roots(context)
{
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cjs-observations-"));
    const previous = process.env[DATA_ROOT_VARIABLE];
    const fallback = path.join(directory, "environment");
    process.env[DATA_ROOT_VARIABLE] = fallback;

    context.after(() =>
    {
        if (previous === undefined) delete process.env[DATA_ROOT_VARIABLE];
        else process.env[DATA_ROOT_VARIABLE] = previous;
        fs.rmSync(directory, { recursive: true, force: true });
    });

    return {
        dataDirectory: path.join(directory, "explicit"),
        cacheDirectory: path.join(directory, "cache"),
        fallback,
    };
}

test("the index reads policy and records upstream builds at the explicit data root", async context =>
{
    const { dataDirectory, fallback } = Roots(context);
    fs.mkdirSync(dataDirectory);
    fs.writeFileSync(path.join(dataDirectory, POLICY_FILE), JSON.stringify({
        targets: { eve: { resources: { pin: "41" } } },
    }));
    const index = new CjsToolIndex({
        dataDirectory,
        cache: null,
        fetch: async () => Response.json({ build: 42 }),
    });

    const answer = await index.ResolveTargetBuild("eve", "latest");
    assert.equal(answer.reason, REASONS.pinned);
    assert.equal(answer.build, "41");
    assert.equal(answer.observedLatest, "42");
    assert.equal((await index.ResolveTargetBuild("eve", "43")).build, "43");

    const observations = await CjsToolBuildObservations.read(dataDirectory);
    assert.equal(observations.Latest("eve", "resources").build, "42");
    assert.equal(fs.existsSync(fallback), false);
});

test("the SDE repository records a published build at the explicit data root", async context =>
{
    const { dataDirectory, cacheDirectory, fallback } = Roots(context);
    const repository = new CjsToolSdeRepository({
        dataDirectory,
        cache: new CjsToolCache(cacheDirectory),
        archive: { async ResolveLatest() { return { build: "40", source: "fixture" }; } },
    });

    const answer = await repository.ResolveTargetBuild("eve", "latest");
    assert.equal(answer.build, "40");

    const observations = await CjsToolBuildObservations.read(dataDirectory);
    assert.equal(observations.Latest("eve", "sde").build, "40");
    assert.equal(fs.existsSync(fallback), false);
});
