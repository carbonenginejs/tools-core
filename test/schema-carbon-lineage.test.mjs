import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import {
    deriveCarbonLineage,
    deriveExpectedFields,
    renderClassFile
} from "../src/schema/core/classTool.js";

const require = createRequire(import.meta.url);
const { __test: scanner } = require("../scripts/carbon-blue/convert.cjs");

// Real Carbon headers when the checkout is present (CARBONENGINE_ROOT, else a `carbonengine` checkout beside the
// organization folder); the snippet tests below run everywhere.
const CARBON = process.env.CARBONENGINE_ROOT || path.resolve(import.meta.dirname, "..", "..", "..", "carbonengine");
const hasCarbon = fs.existsSync(path.join(CARBON, "trinity"));
const carbonFile = rel => path.join(CARBON, rel);

/** A schema-document shape from the scanner's own parsers, for one class. */
function scannedDoc(name, header, blue)
{
    const parsed = scanner.parseHeaderFile(scanner.expandLocalClassMacros(fs.readFileSync(carbonFile(header), "utf8")), header);
    const decl = parsed.classes.find(item => item.name === name);
    const exposure = blue ? scanner.parseBlueFile(fs.readFileSync(carbonFile(blue), "utf8"), blue).classes.find(item => item.name === name) : null;
    return {
        cppClass: name, blueClass: name, declarationKind: decl.declarationKind, bases: decl.bases,
        declarations: [ { source: header, line: decl.line } ],
        fields: decl.fields,
        nativeMethods: decl.methods.map(method => ({ cppName: method.name, declaredOn: name, parameters: method.parameters, isConst: method.isConst })),
        blue: exposure ? { exposures: exposure.exposures, interfaces: exposure.interfaces, chainTo: exposure.chainTo ?? null } : { exposures: [], interfaces: [] }
    };
}

const resolverOf = docs => name => docs[name] || null;

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

test("base lists keep Carbon's order, template arguments and both #if branches", () =>
{
    const header = [
        "BLUE_CLASS( Curve ) :",
        "\tpublic Tr2Curve<Tr2MatrixKey, PTr2MatrixKeyVector, Matrix>",
        "{ int m_a; };",
        "BLUE_CLASS( Vec ) : public ITriVector,",
        "#if BLUE_WITH_PYTHON",
        "\tpublic IPythonMethods,",
        "#endif",
        "\tpublic Vector3",
        "{ int m_b; };",
        "BLUE_INTERFACE_EXPORT( IExported ) : public IRoot { virtual void F() = 0; };"
    ].join("\n");
    const classes = scanner.parseHeaderFile(header, "x.h").classes;
    assert.deepEqual(classes.find(item => item.name === "Curve").bases, [ "Tr2Curve" ]);
    assert.deepEqual(classes.find(item => item.name === "Vec").bases, [ "ITriVector", "IPythonMethods", "Vector3" ]);
    const exported = classes.find(item => item.name === "IExported");
    assert.equal(exported.declarationKind, "interface");
    assert.deepEqual(exported.bases, [ "IRoot" ]);
});

test("declaration lines survive block comments, and overloads stay separate declarations", () =>
{
    const header = [ "/*", " * licence", " */", "BLUE_CLASS( Fx ) : public IRoot", "{",
        "\tvoid Set( const char* name, float v );", "\tvoid Set( const char* name, uint32_t v );", "};" ].join("\n");
    const fx = scanner.parseHeaderFile(header, "fx.h").classes.find(item => item.name === "Fx");
    assert.equal(fx.line, 4);
    assert.deepEqual(fx.methods.filter(method => method.name === "Set").map(method => method.args), [ "const char* name, float v", "const char* name, uint32_t v" ]);
});

test("real headers: AudEmitter keeps Carbon's base order", { skip: !hasCarbon }, () =>
{
    const audEmitter = scannedDoc("AudEmitter", "audio/src/AudEmitter.h");
    assert.deepEqual(audEmitter.bases, [ "IBlueEventListener", "IBluePlacementObserver", "AudGameObjResource", "ITr2DebugRenderable", "ITr2AudEmitter", "ITr2AudParentBall" ]);
    assert.equal(audEmitter.declarations[0].line, 24);
});

// ---------------------------------------------------------------------------
// Lineage: extends carries state, the rest inherit, own tables, chains
// ---------------------------------------------------------------------------

const audioDocs = {
    AudGameObjResource: { cppClass: "AudGameObjResource", declarationKind: "class", bases: [ "IInitialize" ], fields: [ { cppName: "m_position", cppType: "Vector3" } ] },
    ITr2DebugRenderable: { cppClass: "ITr2DebugRenderable", declarationKind: "interface", bases: [ "IRoot" ] },
    ITr2AudEmitter: { cppClass: "ITr2AudEmitter", declarationKind: "interface", bases: [ "IRoot" ] },
    IRootReaderBase: { cppClass: "IRootReaderBase", declarationKind: "class", bases: [], fields: [ { cppName: "m_stack", cppType: "int" } ] },
    Tr2DeviceResourceAL: { cppClass: "Tr2DeviceResourceAL", declarationKind: "class", bases: [], fields: [ { cppName: "m_device", cppType: "void*" } ] }
};
const audEmitterDoc = {
    cppClass: "AudEmitter", blueClass: "AudEmitter", family: "audio", declarationKind: "class",
    bases: [ "IBlueEventListener", "IBluePlacementObserver", "AudGameObjResource", "ITr2DebugRenderable", "ITr2AudEmitter" ],
    declarations: [ { source: "audio/src/AudEmitter.h", line: 23 } ],
    blue: { isExposed: true, exposures: [ { name: "AudEmitter", source: "audio/src/AudEmitter_Blue.cpp", line: 12 } ],
        interfaces: [ { name: "IBlueEventListener" }, { name: "IBluePlacementObserver" }, { name: "ITr2AudEmitter" }, { name: "ITr2DebugRenderable" } ],
        chainTo: { name: "AudGameObjResource", source: "audio/src/AudEmitter_Blue.cpp", line: 40 } },
    attributes: []
};

test("extends is the base that carries state even when Carbon lists interfaces first", () =>
{
    const lineage = deriveCarbonLineage(audEmitterDoc, { resolveDoc: resolverOf(audioDocs) });
    assert.equal(lineage.extends, "AudGameObjResource");
    assert.deepEqual(lineage.inherit, [ "IBlueEventListener", "IBluePlacementObserver", "ITr2DebugRenderable", "ITr2AudEmitter" ]);
    assert.deepEqual(lineage.interfaces, [ "IBlueEventListener", "IBluePlacementObserver", "ITr2AudEmitter", "ITr2DebugRenderable" ]);
    assert.equal(lineage.chainTo, "AudGameObjResource");
    assert.equal(lineage.isIRoot, true);
});

test("IRoot listed beside a stateful plain base comes through inherit (DictReader : IRoot, IRootReaderBase)", () =>
{
    const doc = { cppClass: "DictReader", declarationKind: "class", bases: [ "IRoot", "IRootReaderBase" ], blue: { exposures: [ { name: "DictReader" } ], interfaces: [] } };
    const lineage = deriveCarbonLineage(doc, { resolveDoc: resolverOf(audioDocs) });
    assert.equal(lineage.extends, "IRootReaderBase");
    assert.deepEqual(lineage.inherit, [ "IRoot" ]);
});

test("a plain AL class stays plain: its AL base, no IRoot, no exposure table", () =>
{
    const doc = { cppClass: "Tr2TextureAL", declarationKind: "class", bases: [ "Tr2DeviceResourceAL" ], blue: { exposures: [], interfaces: [] }, attributes: [], fields: [ { cppName: "m_desc", cppType: "int" } ] };
    const lineage = deriveCarbonLineage(doc, { resolveDoc: resolverOf(audioDocs) });
    assert.equal(lineage.extends, "Tr2DeviceResourceAL");
    assert.equal(lineage.isIRoot, false);
    assert.equal(lineage.exposed, false);
    const source = renderClassFile(deriveExpectedFields(doc), { js: true, doc, resolveDoc: resolverOf(audioDocs) });
    assert.match(source, /export class Tr2TextureAL extends Tr2DeviceResourceAL/);
    assert.doesNotMatch(source, /@blue\.(interface|inherit|chainTo)|IRoot/);
});

test("the emitter writes extends and a define bag with Carbon's bases, interface table and chain", () =>
{
    const resolveDoc = resolverOf(audioDocs);
    const source = renderClassFile(deriveExpectedFields(audEmitterDoc), { js: true, doc: audEmitterDoc, resolveDoc });
    assert.ok(source.includes([
        "@be.define({",
        '  name: "AudEmitter",',
        "  inherit: [ IBlueEventListener, IBluePlacementObserver, AudGameObjResource, ITr2DebugRenderable, ITr2AudEmitter ],",
        "  interfaces: [ IBlueEventListener, IBluePlacementObserver, ITr2AudEmitter, ITr2DebugRenderable ],",
        "  members: [],",
        "  chainTo: AudGameObjResource",
        "})",
        "export class AudEmitter extends AudGameObjResource"
    ].join("\n")), source);
    assert.match(source, /import \{ IBlueEventListener, IBluePlacementObserver \} from "@carbonenginejs\/runtime\/blue";/);
    // A class mapping only itself lists no interfaces: the define implies IRoot and the class.
    const self = { ...audEmitterDoc, cppClass: "Lone", blueClass: "Lone", bases: [ "IRoot" ], blue: { exposures: [ { name: "Lone" } ], interfaces: [ { name: "Lone" } ] } };
    assert.ok(renderClassFile(deriveExpectedFields(self), { js: true, doc: self }).includes('@be.define({\n  name: "Lone",\n  inherit: [ IRoot ],\n  members: []\n})\nexport class Lone extends IRoot'));
});

test("real Carbon: EveChildCloud2 maps nine interfaces and ends its table; StretchAudio maps IStretchAudio", { skip: !hasCarbon }, () =>
{
    const cloud = scannedDoc("EveChildCloud2", "trinity/trinity/Eve/SpaceObject/Children/EveChildCloud2.h", "trinity/trinity/Eve/SpaceObject/Children/EveChildCloud2_Blue.cpp");
    const lineage = deriveCarbonLineage(cloud);
    assert.deepEqual(lineage.interfaces, [ "ITr2VolumetricRenderable", "IInitialize", "INotify", "IListNotify", "EveSpaceObjectChild", "IEveSpaceObjectChild", "ITr2Renderable", "ITr2LightOwner", "EveEntity" ]);
    assert.equal(lineage.chainTo, null);
    const stretch = deriveCarbonLineage(scannedDoc("StretchAudio", "audio/src/Components/StretchAudio.h", "audio/src/Components/StretchAudio_Blue.cpp"));
    assert.deepEqual(stretch.interfaces, [ "IInitialize", "ITr2DebugRenderable", "IStretchAudio" ]);
    assert.equal(stretch.chainTo, null);
});
