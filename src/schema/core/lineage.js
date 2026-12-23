// carbon-class lineage: what a Carbon declaration says a JavaScript class
// must extend, inherit, map and chain to.
//
// Sources of the rules:
// - extends / inherit: `extends` is the base that
//   CARRIES STATE (Carbon's concrete base, even when Carbon lists interfaces
//   first, `AudEmitter : IBlueEventListener, ..., AudGameObjResource`,
//   AudEmitter.h:23), every other base comes through `@blue.inherit`, and
//   only what is an IRoot in Carbon becomes one.
// - interface / chainTo: Carbon's `_Blue.cpp` table - `MAP_INTERFACE` lines
//   and `EXPOSURE_END()` / `EXPOSURE_CHAINTO( P )` (BlueExposureMacros.h:129-175).
//   Every exposed class carries its own table: one that inherits IRoot's would
//   answer QueryInterface as IRoot.
import fs from "node:fs";
import path from "node:path";

/** @typedef {import("../../utils.js").JsonValue} JsonValue */

/**
 * Resolves a Carbon class name to its schema document, or to null for a name the schema does not hold.
 *
 * @typedef {function(string): (object|null)} CjsToolSchemaDocResolver
 */

/**
 * One Carbon base, classified.
 *
 * @typedef {object} CjsToolCarbonBase
 * @property {string} name The base's name.
 * @property {string} kind `IRoot`, `interface` or `state`.
 * @property {boolean} known Whether the schema holds the base; an unscanned base is judged by its name.
 */

/**
 * Where a row of a Carbon declaration or exposure table sits, as the scan recorded it.
 *
 * @typedef {object} CjsToolSchemaSite
 * @property {string} [source] The source file.
 * @property {number} [line] The line in it.
 */

/**
 * What Carbon says the JavaScript class must declare.
 *
 * @typedef {object} CjsToolCarbonLineage
 * @property {string|null} className The class's Carbon name.
 * @property {Array<CjsToolCarbonBase>} bases Carbon's bases, classified, in declaration order.
 * @property {string|null} extends The base the class extends: the first that carries state, else the first.
 * @property {Array<string>} inherit The other bases that `extends` does not already reach, in order.
 * @property {boolean} exposed Whether Carbon exposes the class.
 * @property {Array<string>} interfaces The `MAP_INTERFACE` rows other than the class itself, each once, in
 *   order.
 * @property {Object<string, CjsToolSchemaSite>} interfaceSites Where each interface row sits, by interface,
 *   for the rows the scan placed.
 * @property {string|null} chainTo The `EXPOSURE_CHAINTO` parent, or null.
 * @property {CjsToolSchemaSite|null} chainSite Where the chain row sits, or null when the scan did not place it.
 * @property {boolean} chainKnown Whether the scan captured the chain at all.
 * @property {boolean} isIRoot Whether the class is an IRoot through any base.
 * @property {Array<string>} notes Warnings about the lineage: more than one base carries state, or an
 *   unscanned base was judged to carry state by its name.
 * @property {JsonValue} declaration The first declaration the schema records, or null.
 * @property {CjsToolSchemaSite|null} exposure Where the first exposure table sits, or null when there is none.
 */

// ---------------------------------------------------------------------------
// Schema documents by class name
// ---------------------------------------------------------------------------

/**
 * Builds a lookup from Carbon class name to its schema document across the
 * whole schema tree, reading documents lazily.
 * @param {string|null} schemaRoot Schema tree root holding `index.json`.
 * @returns {CjsToolSchemaDocResolver} Resolver; null for an unscanned name.
 */
export function createSchemaDocResolver(schemaRoot)
{
    const paths = new Map();
    const cache = new Map();
    const rootIndex = schemaRoot ? path.join(schemaRoot, "index.json") : null;
    if (rootIndex && fs.existsSync(rootIndex))
    {
        for (const family of JSON.parse(fs.readFileSync(rootIndex, "utf8")).families || [])
        {
            const familyIndex = path.join(schemaRoot, family.index);
            if (!fs.existsSync(familyIndex)) continue;
            for (const item of JSON.parse(fs.readFileSync(familyIndex, "utf8")).classes || [])
            {
                const file = path.join(schemaRoot, family.name, item.jsonFile);
                for (const name of [ item.cppClass, item.blueClass ])
                {
                    // First family wins; a name scanned in two families is the same declaration twice.
                    if (name && !paths.has(name)) paths.set(name, file);
                }
            }
        }
    }
    return name =>
    {
        if (!paths.has(name)) return null;
        if (!cache.has(name)) cache.set(name, JSON.parse(fs.readFileSync(paths.get(name), "utf8")));
        return cache.get(name);
    };
}

/** Last `::` segment, without template arguments. */
function baseName(name)
{
    return String(name || "").replace(/<[\s\S]*$/, "").trim().split("::").pop().trim();
}

const docBases = doc => (Array.isArray(doc?.bases) ? doc.bases : []).map(baseName).filter(Boolean);

/** Whether a scanned class holds state of its own or through any base. */
function carriesState(doc, resolveDoc, seen)
{
    const name = doc.cppClass || doc.blueClass;
    if (seen.has(name)) return false;
    seen.add(name);
    if (doc.declarationKind === "interface") return false;
    const fields = (Array.isArray(doc.fields) ? doc.fields : []).filter(field => !field.static);
    if (fields.length || (doc.attributes || []).length || (doc.black?.fields || []).length) return true;
    return docBases(doc).some(base =>
    {
        const baseDoc = resolveDoc(base);
        return baseDoc ? carriesState(baseDoc, resolveDoc, seen) : false;
    });
}

/**
 * Classifies one Carbon base.
 * - `IRoot`: Blue's root interface.
 * - `interface`: `BLUE_INTERFACE`, or a plain class with no state (pure or
 *   behaviour-only; `@blue.inherit` carries its methods completely).
 * - `state`: a class with fields of its own or through its bases.
 * An unscanned base is judged by name (`I` + capital = interface) and marked
 * `known: false`.
 * @param {string} name Base name.
 * @param {CjsToolSchemaDocResolver} resolveDoc Schema document resolver.
 * @returns {CjsToolCarbonBase} Classification.
 */
export function classifyCarbonBase(name, resolveDoc)
{
    if (name === "IRoot") return { name, kind: "IRoot", known: true };
    const doc = resolveDoc(name);
    if (!doc) return { name, kind: /^I[A-Z]/.test(name) ? "interface" : "state", known: false };
    return { name, kind: carriesState(doc, resolveDoc, new Set()) ? "state" : "interface", known: true };
}

/**
 * Every Carbon base reachable from a class, by name. Bases are followed
 * through their schema documents, each one visited once.
 *
 * @param {string} name Class name.
 * @param {CjsToolSchemaDocResolver} resolveDoc Schema document resolver.
 * @param {Set<string>} [out=new Set()] Set the base names are added to.
 * @returns {Set<string>} The `out` set, holding every reachable base name.
 */
export function carbonBaseClosure(name, resolveDoc, out = new Set())
{
    for (const base of docBases(resolveDoc(name)))
    {
        if (out.has(base)) continue;
        out.add(base);
        carbonBaseClosure(base, resolveDoc, out);
    }
    return out;
}

const blueName = item => baseName(typeof item === "string" ? item : item?.name);

/**
 * What Carbon says the JavaScript class must declare.
 * @param {object} doc Class schema document.
 * @param {object} [options={}] Lineage options.
 * @param {CjsToolSchemaDocResolver} [options.resolveDoc] Resolver for base documents; every base is unscanned
 *   when absent.
 * @returns {CjsToolCarbonLineage} `{ className, bases, extends, inherit, exposed, interfaces, interfaceSites,
 *   chainTo, chainSite, chainKnown, isIRoot, notes, declaration, exposure }`.
 */
export function deriveCarbonLineage(doc, options = {})
{
    const resolveDoc = options.resolveDoc || (() => null);
    const className = doc.cppClass || doc.blueClass || null;
    const bases = docBases(doc).map(base => classifyCarbonBase(base, resolveDoc));
    const stateful = bases.filter(base => base.kind === "state");
    const notes = [];

    const extendsBase = stateful[0]?.name ?? bases[0]?.name ?? null;
    const reached = new Set(extendsBase && extendsBase !== "IRoot" ? carbonBaseClosure(extendsBase, resolveDoc) : []);
    if (extendsBase) reached.add(extendsBase);
    const inherit = [];
    for (const base of bases)
    {
        if (base.name === extendsBase || reached.has(base.name) || inherit.includes(base.name)) continue;
        inherit.push(base.name);
        for (const reachedBase of carbonBaseClosure(base.name, resolveDoc)) reached.add(reachedBase);
    }
    if (stateful.length > 1)
    {
        notes.push(`Carbon has ${stateful.length} bases that carry state (${stateful.map(base => base.name).join(", ")}); `
            + `extends takes ${stateful[0].name}, and inherit installs the others' methods but not their fields: linearise by hand.`);
    }
    for (const base of bases.filter(item => !item.known && item.kind === "state"))
    {
        notes.push(`${base.name} is not in the scanned schema; judged ${base.kind} by its name.`);
    }

    const exposures = Array.isArray(doc.blue?.exposures) ? doc.blue.exposures : [];
    const exposed = exposures.length > 0;
    const interfaces = [];
    const interfaceSites = {};
    for (const item of doc.blue?.interfaces || [])
    {
        const name = blueName(item);
        if (!name || name === className || interfaces.includes(name)) continue;
        interfaces.push(name);
        if (item?.source) interfaceSites[name] = { source: item.source, line: item.line };
    }
    const chainKnown = Boolean(doc.blue && Object.hasOwn(doc.blue, "chainTo"));
    const chainTo = chainKnown && doc.blue.chainTo ? blueName(doc.blue.chainTo) : null;
    const chainSite = doc.blue?.chainTo?.source ? { source: doc.blue.chainTo.source, line: doc.blue.chainTo.line } : null;
    const isIRoot = extendsBase === "IRoot" || reached.has("IRoot") || bases.some(base => base.name === "IRoot");

    return {
        className,
        bases,
        extends: extendsBase,
        inherit,
        exposed,
        interfaces,
        interfaceSites,
        chainTo,
        chainSite,
        chainKnown,
        isIRoot,
        notes,
        declaration: Array.isArray(doc.declarations) && doc.declarations.length ? doc.declarations[0] : null,
        exposure: exposures[0] ? { source: exposures[0].source, line: exposures[0].line } : null
    };
}
