import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

// Preload before the suite imports any tools. Each test process gets private
// roots, including the command-line tools it launches with its environment.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cjs-test-roots-"));

process.env.CJS_TOOL_CACHE = path.join(directory, "cache");
process.env.CJS_TOOL_DATA = path.join(directory, "data");

process.once("exit", () => fs.rmSync(directory, { recursive: true, force: true }));
