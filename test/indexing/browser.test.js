import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("index lookup and parsing import only portable source modules", async () =>
{
    const root = new URL("../../src/", import.meta.url);
    const files = new Set([
        new URL("indexing/CjsToolIndexGraph.js", root).href,
        new URL("indexing/CjsToolIndexGroup.js", root).href,
    ]);

    for (const file of files)
    {
        const source = await readFile(new URL(file), "utf8");
        const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu, "");
        assert.doesNotMatch(code, /\b(?:Buffer|process)\b|\brequire\s*\(/u, file);

        for (const [, specifier] of code.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/gu))
        {
            assert.match(specifier, /^\.\.?\//u, file);
            const dependency = new URL(specifier, file).href;
            assert.ok(dependency.startsWith(root.href), dependency);
            files.add(dependency);
        }
    }
});
