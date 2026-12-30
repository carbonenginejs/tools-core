import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { isDefaultCacheRoot, resolveCacheRoot } from "../src/cache/resolveCacheRoot.js";

const PackageDirectory = fileURLToPath(new URL("../", import.meta.url));

function Fixture(context)
{
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cjs-routing-"));
    const cache = path.join(cwd, "configured cache");
    const data = path.join(cwd, "configured data");

    context.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    function Run(file, ...args)
    {
        const script = path.resolve(PackageDirectory, file);
        return execFileSync(process.execPath, [ script, ...args ], {
            cwd,
            env: { ...process.env, CJS_TOOL_CACHE: cache, CJS_TOOL_DATA: data },
            encoding: "utf8",
        });
    }

    return { cwd, cache, data, Run };
}

test("the cache default is stable across working directories and explicit roots take precedence", context =>
{
    const { cwd, cache, data } = Fixture(context);
    const expected = path.resolve(PackageDirectory, "..", ".cache", "tool-core");
    const env = { CJS_TOOL_CACHE: cache };
    assert.equal(resolveCacheRoot(undefined, { env: {} }), expected);
    assert.equal(isDefaultCacheRoot(expected), true);
    assert.equal(isDefaultCacheRoot(cache), false);
    assert.equal(resolveCacheRoot(undefined, { env }), cache);
    assert.equal(resolveCacheRoot(data, { env }), data);

    const moduleUrl = new URL("../src/cache/resolveCacheRoot.js", import.meta.url);
    const result = execFileSync(process.execPath, [
        "--input-type=module", "--eval",
        `import { resolveCacheRoot } from "${moduleUrl}"; process.stdout.write(resolveCacheRoot(undefined, { env: {} }));`,
    ], { cwd, encoding: "utf8" });
    assert.equal(result, expected);
});

test("suite preload isolates inherited roots for tools and cleans up its own directory", context =>
{
    const { cwd, cache, data } = Fixture(context);
    const preload = new URL("../test-support/isolated-roots.js", import.meta.url);
    const result = execFileSync(process.execPath, [
        "--import", preload.href, "--eval",
        `console.log(JSON.stringify([process.env.CJS_TOOL_CACHE, process.env.CJS_TOOL_DATA]))`,
    ], {
        cwd,
        env: { ...process.env, CJS_TOOL_CACHE: cache, CJS_TOOL_DATA: data },
        encoding: "utf8",
    });
    const [ actualCache, actualData ] = JSON.parse(result);
    assert.notEqual(actualCache, cache);
    assert.notEqual(actualData, data);
    assert.notEqual(actualCache, actualData);
    assert.equal(path.dirname(actualCache), path.dirname(actualData));
    assert.equal(fs.existsSync(path.dirname(actualCache)), false);
});

test("overlay import keeps manifests and payloads at the configured or explicit data root", context =>
{
    const { cwd, cache, data, Run } = Fixture(context);
    const source = path.join(cwd, "input");
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, "sample.bin"), "sample");

    for (const [ name, root, flags ] of [
        [ "configured", data, [] ],
        [ "explicit", path.join(cwd, "selected"), [ "--data", "selected" ] ],
    ])
    {
        Run("bin/cjs-overlay-import.js", "--name", name, "--mode", "fallback", "--dir", source, ...flags);
        const overlays = path.join(root, "games", "eve", "overlays");
        assert.deepEqual(fs.readdirSync(overlays), [ name ]);
        assert.ok(fs.readdirSync(path.join(root, "ResFiles")).length);
    }

    assert.deepEqual(fs.readdirSync(path.join(data, "games", "eve", "overlays")), [ "configured" ]);
    assert.equal(fs.existsSync(path.join(cwd, "data.local")), false);
    assert.equal(fs.existsSync(cache), false);
});

test("survey finds the latest cached index and honours explicit input and output paths", context =>
{
    const { cwd, cache, data, Run } = Fixture(context);
    const script = "scripts/survey_solid_colour_textures.js";
    const indexes = path.join(cache, "targets", "eve", "builds", "10", "indexes");
    const older = path.join(cache, "targets", "eve", "builds", "9", "indexes");
    fs.mkdirSync(indexes, { recursive: true });
    fs.mkdirSync(older, { recursive: true });
    const index = path.join(indexes, "resfileindex.txt");
    // No matching textures, so these invocations stay offline.
    fs.writeFileSync(index, "");
    fs.writeFileSync(path.join(older, "resfileindex.txt"), "");
    const output = Run(script);
    assert.ok(output.includes("index: " + index));

    const reports = [ "solid-colour-map.json", "solid-colour-textures.csv", "solid-colour-textures.md" ];
    assert.deepEqual(fs.readdirSync(path.join(cache, "surveys")).sort(), reports);

    fs.writeFileSync(path.join(cwd, "chosen.txt"), "");
    const selected = Run(script, "--index", "chosen.txt", "--out", "reports");
    assert.ok(selected.includes("index: chosen.txt"));
    assert.deepEqual(fs.readdirSync(path.join(cwd, "reports")).sort(), reports);
    assert.equal(fs.existsSync(data), false);
});
