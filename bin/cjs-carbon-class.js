#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    loadSchemaDoc,
    deriveExpectedFields,
    renderClassFile,
    renderEnums,
    createSchemaDocResolver
} from "../src/schema/core/classTool.js";

// One resolver per schema tree: it reads every family index once.
const resolvers = new Map();
function resolverFor(schemaRoot)
{
    if (!resolvers.has(schemaRoot)) resolvers.set(schemaRoot, createSchemaDocResolver(schemaRoot));
    return resolvers.get(schemaRoot);
}

/** The carbon-blue reports a class's exposure rows come from: this package's own, or CARBON_BLUE_REPORTS. */
const REPORTS = process.env.CARBON_BLUE_REPORTS
    ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "carbon-blue", "reports");

/**
 * Carbon's exposure rows for a class, in source order, from the record holding its EXPOSURE_BEGIN, the first report
 * winning. They order the define bag's members and give each optional-args method its count.
 *
 * @param {string} className The Carbon class.
 * @returns {Array<object>|undefined} The rows, or undefined when no report holds the class.
 */
function exposureRowsFor(className)
{
    for (const file of [ "latest.json", "trinity-root-latest.json" ])
    {
        const full = path.join(REPORTS, file);
        if (!fs.existsSync(full)) continue;
        const report = JSON.parse(fs.readFileSync(full, "utf8"));
        const record = report.classes.find(item => item.name === className && item.blue && item.blue.exposures && item.blue.exposures.length);
        if (record) return record.blue.rows;
    }
    return undefined;
}

/**
 * The C++ method names of a class and its bases, as the carbon-blue reports record them, the first report holding a
 * class winning, so a glue method knows when its exposed name is already a method's.
 *
 * @param {string} className The Carbon class.
 * @returns {Set<string>} The method names.
 */
function cppMethodsFor(className)
{
    const records = new Map();
    for (const file of [ "latest.json", "trinity-root-latest.json" ])
    {
        const full = path.join(REPORTS, file);
        if (!fs.existsSync(full)) continue;
        for (const record of JSON.parse(fs.readFileSync(full, "utf8")).classes)
        {
            if (!records.has(record.name)) records.set(record.name, record);
        }
    }
    const names = new Set();
    const seen = new Set();
    const collect = name =>
    {
        const record = records.get(name.split("<")[0].split("::").pop());
        if (record === undefined || seen.has(record)) return;
        seen.add(record);
        for (const method of record.methods || []) names.add(method.name);
        for (const base of record.bases || []) collect(base);
    };
    collect(className);
    return names;
}

const HELP = `Usage:
  carbon-class --emit <ClassName> [--family <f>] [--schema <doc.json>] [--out <file>]
  carbon-class --emit-enums [--family <f>] [--schema <enums.json>] [--out <file>]

Checking a runtime class against Carbon is the runtime's lints: lint:exposure-bags, lint:exposure-chains,
lint:carbon-methods, lint:marker-tags, audit:decorator-target and lint:struct-defaults (see the README).

Options:
  --emit <ClassName>    Generate the source-shaped class file from schema.
  --emit-enums          Generate enums from schema enums.json (filter by --family).
  --schema <doc.json>   Explicit schema doc path (overrides family/class lookup).
  --schema-root <dir>   Schema tree root (default: packaged src/schema).
  --family <f>          Schema family used to locate the doc.
  --out <file>          Write emitted class text to a new file, or verify an existing file.
  --include-inherited   Include fields declared outside the concrete class (the default).
  --exclude-inherited   Omit fields declared outside the concrete class.
  --js                  Emit .js-style output (no TS annotations).
  --force               Overwrite an existing --out file when it differs.
  --json                Machine-readable output (agents).
  --help, -h            Show this help.
  --version             Print version.

Exit codes: 0 written or verified, 1 differs or nothing to emit, 2 usage error, 3 schema doc missing/ambiguous.
`;

function readArgValue(argv, index, flag)
{
    const value = argv[index];
    if (value === undefined || value.startsWith("--"))
    {
        throw usageError(`Missing value for ${flag}`);
    }
    return value;
}

function usageError(message)
{
    const error = new Error(message);
    error.code = "usage";
    return error;
}

function parseArgs(argv)
{
    const options = {
        emit: null,
        emitEnums: false,
        schema: null,
        schemaRoot: null,
        family: null,
        out: null,
        includeInherited: null,
        js: false,
        force: false,
        json: false,
        help: false,
        version: false
    };

    for (let i = 0; i < argv.length; i++)
    {
        const arg = argv[i];
        switch (arg)
        {
            case "--help": case "-h": options.help = true; break;
            case "--version": options.version = true; break;
            case "--emit": options.emit = readArgValue(argv, ++i, arg); break;
            case "--emit-enums": options.emitEnums = true; break;
            case "--schema": options.schema = readArgValue(argv, ++i, arg); break;
            case "--schema-root": options.schemaRoot = readArgValue(argv, ++i, arg); break;
            case "--family": options.family = readArgValue(argv, ++i, arg); break;
            case "--out": options.out = readArgValue(argv, ++i, arg); break;
            case "--include-inherited": options.includeInherited = true; break;
            case "--exclude-inherited": options.includeInherited = false; break;
            case "--js": options.js = true; break;
            case "--force": options.force = true; break;
            case "--json": options.json = true; break;
            default:
                if (arg.startsWith("--")) throw usageError(`Unknown option ${arg}`);
                throw usageError(`Unexpected argument ${arg}`);
        }
    }

    return options;
}

function exitCodeForError(error)
{
    switch (error.code)
    {
        case "schema-doc-missing":
        case "schema-doc-ambiguous":
            return 3;
        case "usage":
            return 2;
        default:
            return 2;
    }
}

function normalizeGeneratedText(text)
{
    return String(text).replace(/\r\n?/g, "\n");
}

function renderTextDiff(actual, expected, filePath, maxHunks = 20)
{
    const actualLines = normalizeGeneratedText(actual).split("\n");
    const expectedLines = normalizeGeneratedText(expected).split("\n");
    const max = Math.max(actualLines.length, expectedLines.length);
    const lines = [
        `--- ${filePath} (actual)`,
        `+++ ${filePath} (generated)`
    ];
    let hunks = 0;

    for (let i = 0; i < max; i++)
    {
        if (actualLines[i] === expectedLines[i]) continue;

        lines.push(`@@ line ${i + 1} @@`);
        if (actualLines[i] !== undefined) lines.push(`- ${actualLines[i]}`);
        if (expectedLines[i] !== undefined) lines.push(`+ ${expectedLines[i]}`);

        hunks++;
        if (hunks >= maxHunks)
        {
            lines.push("... diff truncated ...");
            break;
        }
    }

    return lines.join("\n");
}

function runEmit(options)
{
    const className = options.emit;
    const { doc, schemaPath, schemaRoot, family } = loadSchemaDoc({
        schema: options.schema,
        schemaRoot: options.schemaRoot,
        family: options.family,
        className
    });

    const expected = deriveExpectedFields(doc, {
        schemaRoot,
        family,
        includeInherited: options.includeInherited !== false
    });

    if (expected.fallback)
    {
        const message = `carbon-class: ${className}: ${expected.fallback.reason}; nothing to emit.`;
        if (options.json)
        {
            process.stdout.write(`${JSON.stringify({ tool: "carbon-class", mode: "emit", class: className, schemaPath, fieldCount: 0, fallback: expected.fallback }, null, 2)}\n`);
        }
        else
        {
            process.stdout.write(`${message}\n`);
        }
        process.exitCode = 1;
        return;
    }

    const exposureRows = exposureRowsFor(doc.cppClass || doc.blueClass || className);
    if (exposureRows === undefined) process.stderr.write(`carbon-class: no carbon-blue report holds ${className}; its members follow the schema's order.\n`);
    const cppMethods = cppMethodsFor(doc.cppClass || doc.blueClass || className);
    const text = renderClassFile(expected, { js: options.js, doc, resolveDoc: resolverFor(schemaRoot), exposureRows, cppMethods });

    if (options.out)
    {
        const absolute = path.resolve(options.out);
        if (fs.existsSync(absolute))
        {
            const existing = fs.readFileSync(absolute, "utf8");

            if (normalizeGeneratedText(existing) === normalizeGeneratedText(text))
            {
                if (options.json)
                {
                    process.stdout.write(`${JSON.stringify({ tool: "carbon-class", mode: "emit", class: className, schemaPath, out: absolute, fieldCount: expected.fields.length, verified: true }, null, 2)}\n`);
                }
                else
                {
                    process.stdout.write(`carbon-class: verified ${absolute} (${expected.fields.length} field(s))\n`);
                }
                return;
            }

            if (!options.force)
            {
                const diff = renderTextDiff(existing, text, absolute);
                if (options.json)
                {
                    process.stdout.write(`${JSON.stringify({ tool: "carbon-class", mode: "emit", class: className, schemaPath, out: absolute, fieldCount: expected.fields.length, drift: true, diff }, null, 2)}\n`);
                }
                else
                {
                    process.stdout.write(`carbon-class: existing file differs from generated output; refusing to overwrite ${absolute} (pass --force to replace).\n${diff}\n`);
                }
                process.exitCode = 1;
                return;
            }
        }

        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, text, "utf8");
        if (options.json)
        {
            process.stdout.write(`${JSON.stringify({ tool: "carbon-class", mode: "emit", class: className, schemaPath, out: absolute, fieldCount: expected.fields.length }, null, 2)}\n`);
        }
        else
        {
            process.stdout.write(`carbon-class: wrote ${absolute} (${expected.fields.length} field(s))\n`);
        }
    }
    else if (options.json)
    {
        process.stdout.write(`${JSON.stringify({ tool: "carbon-class", mode: "emit", class: className, schemaPath, fieldCount: expected.fields.length, text }, null, 2)}\n`);
    }
    else
    {
        process.stdout.write(text);
    }
}

function runEmitEnums(options)
{
    const schemaRoot = options.schemaRoot
        ? path.resolve(options.schemaRoot)
        : path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "schema");
    const enumsPath = options.schema ? path.resolve(options.schema) : path.join(schemaRoot, "enums.json");
    const raw = JSON.parse(fs.readFileSync(enumsPath, "utf8"));
    const map = raw.enums || raw;
    let list = Array.isArray(map) ? map : Object.values(map);
    if (options.family) list = list.filter(entry => entry && entry.family === options.family);
    // Class-owned enums are emitted as statics on their owning/consuming
    // classes. --emit-enums is reserved for unowned shared vocabularies.
    list = list.filter(entry =>
        entry && entry.name && !entry.ownerClass && Array.isArray(entry.values)
    );

    const text = renderEnums(list, { js: options.js });

    if (options.out)
    {
        const absolute = path.resolve(options.out);
        if (fs.existsSync(absolute))
        {
            const existing = fs.readFileSync(absolute, "utf8");
            if (normalizeGeneratedText(existing) === normalizeGeneratedText(text))
            {
                process.stdout.write(`carbon-class: verified ${absolute} (${list.length} enum(s))\n`);
                return;
            }
            if (!options.force)
            {
                process.stdout.write(`carbon-class: existing file differs from generated output; refusing to overwrite ${absolute} (pass --force to replace).\n${renderTextDiff(existing, text, absolute)}\n`);
                process.exitCode = 1;
                return;
            }
        }
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, text, "utf8");
        process.stdout.write(`carbon-class: wrote ${absolute} (${list.length} enum(s))\n`);
    }
    else
    {
        process.stdout.write(text);
    }
}

function main()
{
    let options;
    try
    {
        options = parseArgs(process.argv.slice(2));
    }
    catch (error)
    {
        process.stderr.write(`${error.message}\n\n${HELP}`);
        process.exitCode = exitCodeForError(error);
        return;
    }

    if (options.help)
    {
        process.stdout.write(HELP);
        return;
    }
    if (options.version)
    {
        try
        {
            const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
            process.stdout.write(`${pkg.version}\n`);
        }
        catch
        {
            process.stdout.write("unknown\n");
        }
        return;
    }

    try
    {
        if (options.emit)
        {
            runEmit(options);
        }
        else if (options.emitEnums)
        {
            runEmitEnums(options);
        }
        else
        {
            process.stderr.write(`carbon-class: nothing to do.\n\n${HELP}`);
            process.exitCode = 2;
        }
    }
    catch (error)
    {
        process.stderr.write(`carbon-class: ${error.message}\n`);
        process.exitCode = exitCodeForError(error);
    }
}

main();
