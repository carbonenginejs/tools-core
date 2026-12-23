import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
    deriveExpectedFields,
    KNOWN_TYPE_KINDS,
    renderClassFile
} from "../src/schema/core/classTool.js";
import { DEFAULT_FIELD_RESOLUTIONS } from "../src/schema/core/schemaFieldResolutions.js";

test("explicit resource descriptors survive emission without native resource inference", () =>
{
    const native = deriveExpectedFields({ blueClass: "Fixture", cppClass: "Fixture", attributes: [
        { blueName: "geometry", member: "m_geometry", cppType: "TriGeometryResPtr", flags: ["READWRITE", "PERSIST"] }
    ] });
    assert.equal(native.fields[0].kind, "rootRef");
    assert.equal(native.fields[0].type, undefined);
    assert.doesNotMatch(renderClassFile(native, { js: true }), /@meta\.type\.resource/);

    const descriptor = { kind: "rootRef", className: "TriGeometryRes", runtimeOnly: true };
    const expected = { ...native, fields: [{ ...native.fields[0], type: descriptor }] };
    const snapshot = structuredClone(expected);
    const source = renderClassFile(expected, { js: true });
    assert.match(source, /@type\.resource\("TriGeometryRes"\)/);
    assert.deepEqual(expected, snapshot, "canonical projection does not mutate an explicit input record");

    const ordinary = { ...native, fields: [{ ...native.fields[0], type: { ...descriptor, runtimeOnly: false } }] };
    assert.match(renderClassFile(ordinary, { js: true }), /@type\.object\.ref\("TriGeometryRes"\)/);
});

test("verified raw layouts become structList declarations naming their record class", () =>
{
    for (const [className, name] of [["Tr2Effect", "options"], ["Tr2Effect", "constParameters"],
        ["Tr2CurveScalar", "keys"], ["Tr2CurveQuaternion", "keys"]])
    {
        const structure = DEFAULT_FIELD_RESOLUTIONS[className][name].wire.structure;
        for (const attributes of [false, true])
        {
            const black = { names: { [name]: ["name"], [`m_${name}`]: ["member"] },
                cppType: `${structure.name}StructureList`, wireType: "container", container: "list",
                structure, flags: ["READWRITE", "PERSIST"] };
            const doc = { blueClass: className, cppClass: className,
                ...(attributes ? { attributes: [{ blueName: name, member: `m_${name}`, black }] }
                    : { black: { fields: [black] } }) };
            const expected = deriveExpectedFields(doc);
            assert.equal(expected.fields[0].kind, "structList");
            assert.equal(expected.fields[0].typeArg, structure.name);
            // The reviewed layout is kept for review; the declaration does not carry it.
            assert.deepEqual(expected.fields[0].structure, structure);
            const source = renderClassFile(expected, { js: true });
            assert.ok(source.includes(`@type.structList("${structure.name}")`), source);
            assert.doesNotMatch(source, /rawStruct|"structure"/);
        }
    }
});

test("a custom binary block generates @type.binary beside its value type", () =>
{
    // MAP_ATTRIBUTE_AS_CUSTOM_BINARY_BLOCK: BINARYBLOCK, always PERSISTONLY.
    for (const [className, name, value] of [["EveSOFDataDecalIndexBuffer", "indexBuffer", "Uint32Array"], ["Tr2ActionPython", "state", "Uint8Array"]])
    {
        const black = { names: { [name]: ["name"] }, wireType: "binaryBlock", beType: "BINARYBLOCK", flags: ["PERSISTONLY"] };
        const expected = deriveExpectedFields({ blueClass: className, cppClass: className, black: { fields: [black] } });
        assert.equal(expected.fields[0].kind, "typedArray");
        assert.equal(expected.fields[0].typeArg, value);
        assert.equal(expected.fields[0].binary, true);
        const source = renderClassFile(expected, { js: true, doc: { cppClass: className, blue: { exposures: [ { name: className } ], interfaces: [] } } });
        assert.ok(source.includes(`[ be.ATTR, "${name}", be.PERSISTONLY ]`), source);
        assert.ok(source.includes(`  @type.binary\n  @type.typedArray("${value}")\n`), source);
    }
});

test("ordinary reference collections retain one argument without an inferred native layout", () =>
{
    const expected = deriveExpectedFields({ blueClass: "Fixture", cppClass: "Fixture",
        attributes: [{ blueName: "children", cppType: "std::vector<ChildPtr>", black: { wireType: "container", container: "list" } }] });
    assert.equal(expected.fields[0].structure, undefined);
    const source = renderClassFile(expected, { js: true });
    assert.match(source, /@type\.list\("Child"\)/);
    assert.doesNotMatch(source, /rawStruct|structure/);
    const layout = DEFAULT_FIELD_RESOLUTIONS.Tr2Effect.options.wire.structure;
    const explicitArray = deriveExpectedFields({ blueClass: "Fixture", cppClass: "Fixture",
        attributes: [{ blueName: "items", black: { wireType: "container", container: "array", structure: layout } }] });
    assert.equal(explicitArray.fields[0].kind, "structList");
    assert.deepEqual(explicitArray.fields[0].structure, layout);
});

test("embedded color curves retain their allocated destinations in both schema forms", () =>
{
    // Tr2CurveColor.h:40-43, Tr2CurveColor.cpp:10-18 and its Blue IROOT entries.
    const fields = ["r", "g", "b", "a"].map(name => ({
        names: { [name]: ["name"], [`m_${name}`]: ["member"] },
        cppType: "PTr2CurveScalar", beType: "IROOT", wireType: "inlineObject",
        flags: ["READWRITE", "PERSIST"]
    }));
    for (const attributes of [false, true])
    {
        const doc = {
            family: "curves", blueClass: "Tr2CurveColor", cppClass: "Tr2CurveColor",
            ...(attributes ? { attributes: fields.map((black, index) => ({
                blueName: ["r", "g", "b", "a"][index], member: `m_${["r", "g", "b", "a"][index]}`,
                cppType: black.cppType, black
            })) } : { black: { fields } })
        };
        const expected = deriveExpectedFields(doc);
        assert.equal(expected.fields.length, 4);
        for (const field of expected.fields)
        {
            assert.equal(field.kind, "root");
            assert.equal(field.typeArg, "Tr2CurveScalar");
            assert.deepEqual(field.default.value, { __factory: "Tr2CurveScalar" });
        }
        const source = renderClassFile(expected, { doc, js: true });
        assert.match(source, /import \{ Tr2CurveScalar \} from "\.\/Tr2CurveScalar\.js"/);
        assert.equal((source.match(/= new Tr2CurveScalar\(\);/g) || []).length, 4);
    }
});

test("source-proven parameter dictionary and effect resource alias retain reference descriptors", () =>
{
    // Tr2MaterialParameterStore.h:55 and Tr2Effect.h:178-179.
    const cases = [
        ["Tr2MaterialParameterStore", "parameters", "PITriEffectParameterDict", "dict", "map", "ITriEffectParameter"],
        ["Tr2Effect", "resources", "EffectResourceList", "list", "list", "ITriEffectResourceParameter"]
    ];
    for (const [className, name, cppType, container, kind, itemClass] of cases)
    {
        for (const attributes of [false, true])
        {
            const black = { names: { [name]: ["name"], [`m_${name}`]: ["member"] },
                cppType, container, beType: "IROOT", wireType: "container", flags: ["READWRITE", "PERSIST"] };
            const doc = { family: "shader", blueClass: className, cppClass: className,
                ...(attributes ? { attributes: [{ blueName: name, member: `m_${name}`, cppType, black }] }
                    : { black: { fields: [black] } }) };
            const expected = deriveExpectedFields(doc);
            const descriptor = { kind: "rootRef", className: itemClass };
            assert.equal(expected.fields[0].kind, kind);
            assert.deepEqual(expected.fields[0].typeArg, descriptor);
            const source = renderClassFile(expected, { doc, js: true });
            assert.ok(source.includes(`@type.${kind}(${JSON.stringify(descriptor)})`), source);
        }
    }
    const unrelated = deriveExpectedFields({ blueClass: "Other", cppClass: "Other",
        attributes: [{ blueName: "resources", cppType: "EffectResourceList" }] });
    assert.notDeepEqual(unrelated.fields[0].typeArg, { kind: "rootRef", className: "ITriEffectResourceParameter" });
    const unresolved = deriveExpectedFields({ blueClass: "Other", cppClass: "Other",
        attributes: [{ blueName: "entries", cppType: "PUnreviewedDict",
            black: { wireType: "container", container: "dict" } }] });
    assert.equal(unresolved.fields[0].kind, "map");
    assert.equal(unresolved.fields[0].typeArg, null);
});

test("fixed-size members keep their value element type, not a class reference", () =>
{
    // Existing source-backed EveSpaceObjectVSData overrides retain uint32[4]
    // bone offsets and Matrix4[2] custom mask storage.
    const expected = deriveExpectedFields({ blueClass: "EveSpaceObjectVSData", cppClass: "EveSpaceObjectVSData",
        attributes: [
            { blueName: "boneOffsets", member: "boneOffsets", cppType: "uint32_t[4]" },
            { blueName: "customMaskMatrix", member: "customMaskMatrix", cppType: "Matrix4[2]" }
        ] });
    assert.deepEqual(expected.fields.map(field => field.typeArg), ["uint32", "mat4"]);
    const source = renderClassFile(expected, { js: true });
    assert.match(source, /@type\.array\("uint32"\)/);
    assert.match(source, /@type\.array\("mat4"\)/);
});

test("inline wire declarations defeat pointer spelling without changing reference or math declarations", () =>
{
    const expected = deriveExpectedFields({ blueClass: "Fixture", cppClass: "Fixture", attributes: [
        { blueName: "embedded", cppType: "PChild", black: { beType: "IROOT", wireType: "inlineObject" } },
        { blueName: "reference", cppType: "ChildPtr", black: { beType: "IROOTPTR", wireType: "objectRef" } },
        { blueName: "rotation", cppType: "Quaternion", black: { wireType: "inlineObject" } }
    ] });
    assert.deepEqual(expected.fields.map(field => field.kind), ["root", "rootRef", "quat"]);
    // Unknown embedded classes do not acquire an invented allocation policy.
    assert.equal(expected.fields[0].default.value, null);
});

function WriteSchema(root, family, name, doc)
{
    const directory = path.join(root, family);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify(doc), "utf8");
}

function MakeAttributeDoc()
{
    return {
        family: "audio",
        blueClass: "AudEmitter",
        cppClass: "AudEmitter",
        attributes: [
            {
                blueName: "rotation",
                member: "m_authoredRotation",
                cppType: "Quaternion",
                declaredOn: "AudGameObjResource",
                flags: ["READWRITE", "PERSIST", "NOTIFY"],
                default: { json: [0, 0, 0, 1] }
            }
        ]
    };
}

test("cross-owner attributes stay required when the storage owner does not expose them", (t) =>
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "carbon-class-owner-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    WriteSchema(root, "audio", "AudGameObjResource", {
        family: "audio",
        blueClass: "AudGameObjResource",
        cppClass: "AudGameObjResource",
        attributes: []
    });

    const expected = deriveExpectedFields(MakeAttributeDoc(), {
        schemaRoot: root,
        family: "audio"
    });

    assert.deepEqual(expected.fields.map(field => field.name), ["rotation"]);
    assert.equal(expected.meta.inheritedSkipped, 0);
});

test("inherited attributes stay on their exposed runtime base by default", (t) =>
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "carbon-class-owner-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    WriteSchema(root, "audio", "AudGameObjResource", {
        family: "audio",
        blueClass: "AudGameObjResource",
        cppClass: "AudGameObjResource",
        attributes: [
            {
                blueName: "rotation",
                member: "m_authoredRotation",
                cppType: "Quaternion"
            }
        ]
    });

    const expected = deriveExpectedFields(MakeAttributeDoc(), {
        schemaRoot: root,
        family: "audio"
    });

    assert.deepEqual(expected.fields, []);
    assert.equal(expected.meta.inheritedSkipped, 1);
});

test("embedded-struct leaves resolve through docs declared in another family", (t) =>
{
    // The eve smart lights persist m_lightGroupData.* while LightData's schema
    // doc lives in the lights family: leaf type and constructor default must
    // come from the sibling family dir, not fall back to zero.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "carbon-class-cross-family-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    WriteSchema(root, "structs", "LightData", {
        family: "structs",
        blueClass: "LightData",
        cppClass: "LightData",
        blue: { isExposed: false },
        bases: [],
        fields: [
            { cppName: "brightness", cppType: "float", default: { cpp: "1.0f", json: 1, kind: "number" } },
            { cppName: "flags", cppType: "uint16_t", default: { cpp: "1", json: 1, kind: "number" } }
        ]
    });

    const expected = deriveExpectedFields({
        family: "smartLights",
        blueClass: "FixtureSmartLight",
        cppClass: "FixtureSmartLight",
        attributes: [
            {
                blueName: "brightness",
                member: "m_lightGroupData.brightness",
                flags: ["READWRITE", "PERSIST"],
                black: { cppType: "LightData", wireType: "inlineObject" }
            },
            {
                blueName: "flags",
                member: "m_lightGroupData.flags",
                flags: ["READWRITE", "PERSIST"],
                black: { cppType: "LightData", wireType: "inlineObject" }
            }
        ]
    }, {
        schemaRoot: root,
        family: "smartLights"
    });

    assert.deepEqual(expected.fields.map(field => field.name), ["brightness", "flags"]);
    const brightness = expected.fields[0];
    assert.equal(brightness.kind, "float32");
    assert.equal(brightness.cppType, "float");
    assert.equal(brightness.default?.value, 1);
    const flags = expected.fields[1];
    assert.equal(flags.kind, "uint16");
    assert.equal(flags.cppType, "uint16_t");
    assert.equal(flags.default?.value, 1);
});

test("readonly Blue properties retain their live declaration role", () =>
{
    const expected = deriveExpectedFields({
        family: "audio",
        blueClass: "AudEmitter",
        cppClass: "AudEmitter",
        properties: [
            {
                blueName: "front",
                getter: "GetFront",
                readOnly: true,
                cppType: "Vector3"
            }
        ]
    });

    assert.equal(expected.fields.length, 1);
    assert.equal(expected.fields[0].name, "front");
    assert.equal(expected.fields[0].kind, "vec3");
    assert.equal(expected.fields[0].io, "read");
    assert.equal(expected.fields[0].role, "property");
    assert.equal(expected.fields[0].default.determinate, false);
});

test("reviewed native decal fields are merged with Blue attributes without exposing other native state", () =>
{
    const expected = deriveExpectedFields({
        family: "eve",
        blueClass: "EveSpaceObjectDecal",
        cppClass: "EveSpaceObjectDecal",
        blue: { isExposed: true },
        attributes: [
            {
                blueName: "name",
                member: "m_name",
                cppType: "std::string",
                flags: ["READWRITE", "PERSIST"]
            }
        ],
        fields: [
            { cppName: "m_name", cppType: "std::string" },
            { cppName: "m_parentData", cppType: "IEveSpaceObject2::ParentData" },
            { cppName: "m_parentBoneMatrix", cppType: "Matrix" },
            { cppName: "m_invParentBoneMatrix", cppType: "Matrix" },
            { cppName: "m_vertexDeclarationOverride", cppType: "unsigned int" }
        ],
        methods: []
    });

    assert.deepEqual(expected.fields.map(field => field.name), [
        "name",
        "parentData",
        "parentBoneMatrix",
        "invParentBoneMatrix"
    ]);
    assert.equal(expected.fields.find(field => field.name === "parentData").kind, "rawStruct");
    assert.equal(
        expected.fields.find(field => field.name === "parentData").typeArg,
        "IEveSpaceObject2::ParentData"
    );
    assert.equal(expected.fields.find(field => field.name === "parentBoneMatrix").kind, "mat4");
    assert.equal(expected.fields.some(field => field.member === "m_vertexDeclarationOverride"), false);
    assert.deepEqual(expected.meta.reviewedNativeFields, {
        included: ["m_parentData", "m_parentBoneMatrix", "m_invParentBoneMatrix"],
        missing: []
    });
});

test("emitted decal stubs include all renderable and pickable pure contracts", () =>
{
    const methods = [
        ["GetID", "ITr2Pickable"],
        ["GetPickingBatches", "ITr2Pickable"],
        ["GetBatches", "ITr2Renderable"],
        ["HasTransparentBatches", "ITr2Renderable"],
        ["GetSortValue", "ITr2Renderable"],
        ["GetPerObjectData", "ITr2Renderable"]
    ].map(([target, interfaceName]) => ({
        target,
        declaredOn: interfaceName,
        interface: interfaceName,
        virtual: true,
        pureVirtual: true
    }));
    const doc = {
        family: "eve",
        blueClass: "EveSpaceObjectDecal",
        cppClass: "EveSpaceObjectDecal",
        blue: { isExposed: true },
        attributes: [],
        fields: [],
        methods
    };
    const expected = deriveExpectedFields(doc);
    const source = renderClassFile(expected, { doc, js: true });

    assert.deepEqual(expected.methods.map(method => method.name), methods.map(method => method.target));
    for (const method of methods)
    {
        assert.match(source, new RegExp(`\\n  ${method.target}\\(\\.\\.\\.args\\)`));
        assert.match(source, new RegExp(`${method.interface} contract`));
    }
});

test("emitted classes use schema purposes and retain the deterministic fallback", () =>
{
    const expected = {
        fields: [],
        methods: [],
        meta: {
            className: "Tr2AtlasTexture",
            family: "trinityCore",
            shapeHash: "sha256:1234567890abcdef"
        }
    };
    const purpose = "Describes one named subtexture's resource path, pixel rectangle, and owning atlas dimensions.";
    const source = renderClassFile(expected, {
        doc: { family: "trinityCore", purpose: `  ${purpose}\n` },
        js: true
    });

    // Blue does not expose this class, so its JSDoc also carries @carbon.
    assert.ok(source.includes(`/**\n * ${purpose}\n *\n * @carbon\n */`), source);
    assert.ok(!source.includes("purpose:") && !source.includes("family:"));

    const fallback = renderClassFile(expected, { doc: { family: "trinityCore" }, js: true });
    assert.ok(fallback.includes("generated from schema shapeHash 12345678"));
    assert.equal(fallback.includes("purpose:"), false);
    assert.throws(
        () => renderClassFile(expected, { doc: { purpose: "Invalid */ purpose." }, js: true }),
        /cannot close a JSDoc comment/
    );
});

test("emitted math fields import the combined runtime math subpath", () =>
{
    const doc = {
        family: "trinityCore",
        blueClass: "CjsGeneratedVectorHolder",
        cppClass: "CjsGeneratedVectorHolder",
        blue: { isExposed: true },
        attributes: [{
            name: "position",
            member: "m_position",
            cppType: "Vector3",
            beType: "FLOATARRAY",
            wireType: "floatArray",
            length: 3,
            flags: [ "READWRITE" ],
        }],
        fields: [],
        methods: [],
    };
    const source = renderClassFile(deriveExpectedFields(doc), { doc, js: true });

    assert.match(source, /from "@carbonenginejs\/runtime\/math\/vec3";/);
    assert.doesNotMatch(source, /from "@carbonenginejs\/runtime\/vec3";/);
});

function MakeEditFlagDoc()
{
    return {
        family: "audio",
        blueClass: "AudEmitter",
        cppClass: "AudEmitter",
        blue: { exposures: [ { name: "AudEmitter" } ], interfaces: [] },
        attributes: [
            { blueName: "persisted", member: "m_persisted", cppType: "float", flags: ["PERSIST"], default: { json: 0 } },
            { blueName: "edited", member: "m_edited", cppType: "float", flags: ["READWRITE", "PERSIST", "NOTIFY"], default: { json: 0 } },
            { blueName: "stored", member: "m_stored", cppType: "float", flags: ["PERSISTONLY"], default: { json: 0 } }
        ]
    };
}

test("expected edit flags are Carbon's exact set: PERSIST implies no access", () =>
{
    const expected = deriveExpectedFields(MakeEditFlagDoc());
    const byName = Object.fromEntries(expected.fields.map(field => [ field.name, field ]));

    assert.deepEqual(byName.persisted.editFlags, [ "PERSIST" ]);
    assert.deepEqual(byName.persisted.ioDecorators, [ "persist" ]);
    assert.deepEqual(byName.edited.editFlags, [ "READ", "WRITE", "NOTIFY", "PERSIST" ]);
    assert.deepEqual(byName.edited.ioDecorators, [ "readwrite", "persist" ]);
    assert.equal(byName.edited.notify, true);
    assert.deepEqual(byName.stored.editFlags, [ "HIDDEN", "PERSIST" ]);
    assert.deepEqual(byName.stored.ioDecorators, [ "persistOnly" ]);
});

test("Blue property flags follow the exposure macro", () =>
{
    const property = (blueName, macro, extra = {}) => ({ blueName, macro, getter: `Get${blueName}`, setter: `Set${blueName}`, cppType: "float", ...extra });
    const expected = deriveExpectedFields({
        family: "eve",
        blueClass: "EveFixture",
        cppClass: "EveFixture",
        properties: [
            property("plain", "MAP_PROPERTY"),
            property("readonly", "MAP_PROPERTY_READONLY", { setter: null, readOnly: true }),
            property("persisted", "MAP_PROPERTY_PERSISTED")
        ]
    });
    const byName = Object.fromEntries(expected.fields.map(field => [ field.name, field ]));

    assert.deepEqual(byName.plain.editFlags, [ "READ", "WRITE" ]);
    assert.deepEqual(byName.readonly.editFlags, [ "READ" ]);
    assert.deepEqual(byName.persisted.editFlags, [ "READ", "WRITE", "PERSIST" ]);
    assert.deepEqual(byName.persisted.ioDecorators, [ "readwrite", "persist" ]);
});

test("a name exposed as both attribute and property preserves separate roles and flags", () =>
{
    const expected = deriveExpectedFields({
        family: "trinity",
        blueClass: "FixtureParameter",
        cppClass: "FixtureParameter",
        attributes: [
            { blueName: "value", member: "m_value", cppType: "float", flags: [ "PERSISTONLY" ] }
        ],
        properties: [
            { blueName: "value", macro: "MAP_PROPERTY", getter: "GetValue", setter: "SetValue", cppType: "float" }
        ]
    });

    assert.equal(expected.fields.length, 2);
    assert.deepEqual(expected.fields.map(field => [field.role, field.name, field.key]), [
        [ "member", "value", "_value" ],
        [ "property", "value", "value" ]
    ]);
    assert.deepEqual(expected.fields[0].editFlags, [ "HIDDEN", "PERSIST" ]);
    assert.deepEqual(expected.fields[0].ioDecorators, [ "persistOnly" ]);
    assert.deepEqual(expected.fields[1].editFlags, [ "READ", "WRITE" ]);
    assert.deepEqual(expected.fields[1].ioDecorators, [ "readwrite" ]);
    assert.equal(expected.fields[1].getter, "GetValue");
    assert.equal(expected.fields[1].setter, "SetValue");
});

test("emitted bag rows carry the exact flag set", () =>
{
    const doc = MakeEditFlagDoc();
    const source = renderClassFile(deriveExpectedFields(doc), { doc, js: true });

    assert.ok(source.includes('[ be.ATTR, "persisted", be.PERSIST ]'), source);
    assert.ok(source.includes('[ be.ATTR, "edited", be.READWRITE | be.PERSIST | be.NOTIFY ]'), source);
    assert.ok(source.includes('[ be.ATTR, "stored", be.PERSISTONLY ]'), source);
    assert.match(source, /  @type\.float32\n  persisted/u);
});

function MakeShipPropertyDoc()
{
    // EveShip2_Blue.cpp:21-22 persists m_boosters separately from the live
    // GetBoosters/SetBoosters property. These flags must never be unioned.
    return {
        family: "eve",
        blueClass: "FixtureShip",
        cppClass: "FixtureShip",
        blue: { exposures: [ { name: "FixtureShip" } ], interfaces: [] },
        attributes: [{
            blueName: "boosters", member: "m_boosters", cppType: "EveBoosterSet2Ptr",
            flags: ["PERSISTONLY"],
            black: { beType: "IROOTPTR", wireType: "objectRef", cppType: "EveBoosterSet2Ptr" }
        }],
        properties: [{
            blueName: "boosters", macro: "MAP_PROPERTY", getter: "GetBoosters", setter: "SetBoosters",
            cppType: "EveBoosterSet2*", getterReturnType: "EveBoosterSet2*", setterParameterType: "EveBoosterSet2 *"
        }]
    };
}

test("stored and live ship declarations are separate rows: the stored member and the property on its accessors", () =>
{
    const doc = MakeShipPropertyDoc();
    const source = renderClassFile(deriveExpectedFields(doc), { doc, js: true });

    // The stored member is private in JS; MAP_PROPERTY sits on the accessor of the exposed name.
    assert.ok(source.includes('[ be.ATTR, "boosters", be.PERSISTONLY, "_boosters" ]'), source);
    assert.ok(source.includes('[ be.PROP, "boosters" ]'), source);
    assert.match(source, /_boosters = null;/);
    assert.match(source, /@notImplemented\n   \*\/\n  @type\.object\.ref\("EveBoosterSet2"\)\n  get boosters\(\)/);
    assert.match(source, /Carbon property setter SetBoosters\.\n   \*\n   \* @notImplemented\n   \*\/\n  set boosters\(value\)/);
    assert.match(source, /FixtureShip\.SetBoosters is not implemented/);
    assert.doesNotMatch(source, /@meta\.|@be\.map/);
});

// BlueExposureMacrosPython.h:182-230: MAP_PROPERTY_PERSISTED is READWRITE | PERSIST and MAP_PROPERTY_READONLY is READ.
test("property rows follow the property macro", () =>
{
    const doc = MakeShipPropertyDoc();
    doc.attributes = [];
    doc.properties = [
        { ...doc.properties[0], macro: "MAP_PROPERTY_PERSISTED" },
        { blueName: "boosterCount", macro: "MAP_PROPERTY_READONLY", getter: "GetBoosterCount", readOnly: true,
            cppType: "uint32_t", getterReturnType: "uint32_t" }
    ];
    const source = renderClassFile(deriveExpectedFields(doc), { doc, js: true });
    assert.ok(source.includes('[ be.PROP_PERSISTED, "boosters" ]'), source);
    assert.ok(source.includes('[ be.PROP_RO, "boosterCount" ]'), source);
    assert.match(source, /@type\.uint32\n  get boosterCount/);
    assert.doesNotMatch(source, /be\.ATTR/);
});

test("a base's stored member does not hide a separately inherited live property", (t) =>
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "carbon-class-role-owner-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    WriteSchema(root, "eve", "FixtureBase", {
        family: "eve", blueClass: "FixtureBase", cppClass: "FixtureBase",
        attributes: [{ blueName: "boosters", member: "m_boosters", cppType: "EveBoosterSet2Ptr" }]
    });
    const doc = MakeShipPropertyDoc();
    doc.attributes[0].declaredOn = "FixtureBase";
    doc.properties[0].declaredOn = "FixtureBase";
    const expected = deriveExpectedFields(doc, { schemaRoot: root, family: "eve" });
    assert.deepEqual(expected.fields.map(field => [field.role, field.name]), [["property", "boosters"]]);
    assert.equal(expected.meta.inheritedSkipped, 1);
});

test("narrow and wide strings remain distinct through the generator pipeline", () =>
{
    // EveSOFData.h:1516-1517 and EveSOFData_Blue.cpp:920-921.
    const doc = {
        family: "eve", blueClass: "FixtureSoundEmitter", cppClass: "FixtureSoundEmitter",
        attributes: [
            { blueName: "name", member: "m_name", cppType: "std::string", flags: ["READWRITE", "PERSIST"], black: { wireType: "stringRef" } },
            { blueName: "prefix", member: "m_prefix", cppType: "std::wstring", flags: ["READWRITE", "PERSIST"], black: { wireType: "wstringRef" } },
            { blueName: "wide", member: "m_wide", cppType: "std::basic_string<wchar_t, std::char_traits<wchar_t>, std::allocator<wchar_t>>", flags: [] },
            { blueName: "shared", member: "m_shared", cppType: "BlueSharedStringW", flags: [] }
        ]
    };
    const expected = deriveExpectedFields(doc);
    assert.deepEqual(expected.fields.map(field => field.kind), ["string", "wstring", "wstring", "wstring"]);
    const source = renderClassFile(expected, { doc, js: true });
    assert.match(source, /@type\.string\s+name = "";/);
    assert.match(source, /@type\.wstring\s+prefix = "";/);
    assert.equal((source.match(/@type\.wstring/g) || []).length, 3);
});

test("weak references retain their distinct type rather than becoming strong references", () =>
{
    const doc = {
        family: "eve", blueClass: "FixtureWeakRef", cppClass: "FixtureWeakRef",
        attributes: [{
            blueName: "owner", member: "m_owner", cppType: "BlueWeakRef<FixtureShip>", flags: [],
            black: { beType: "IROOTWEAKREF", wireType: "objectRef", cppType: "BlueWeakRef<FixtureShip>" }
        }]
    };
    const expected = deriveExpectedFields(doc);
    assert.equal(expected.fields[0].kind, "rootWeak");
    assert.equal(expected.fields[0].typeArg, "FixtureShip");
    const source = renderClassFile(expected, { doc, js: true });
    assert.match(source, /@type\.object\.weak\("FixtureShip"\)/);
    assert.doesNotMatch(source, /@type\.object\.ref/);
});

test("known method signatures survive derivation and the emitted JSDoc; the method keeps its C++ name", () =>
{
    const parameters = [{ type: "float", name: "scale", default: "1.0f" }];
    const doc = {
        family: "eve", blueClass: "FixtureMethod", cppClass: "FixtureMethod", blue: { exposures: [ { name: "FixtureMethod" } ], interfaces: [] },
        methods: [{
            blueName: "Scale", target: "SetScale", macro: "MAP_METHOD_AND_WRAP",
            returnType: "void", parameters
        }]
    };
    const expected = deriveExpectedFields(doc);
    const source = renderClassFile(expected, { doc, js: true });
    assert.equal(expected.methods[0].returnType, "void");
    assert.deepEqual(expected.methods[0].parameters, parameters);
    assert.match(source, /Native signature: void SetScale\(float scale\)/);
    // The row maps the exposed name to the C++ method, which keeps its Carbon name.
    assert.ok(source.includes('[ be.METHOD, "Scale", be.WRAP, "SetScale" ]'), source);
    assert.match(source, /\n  SetScale\(\.\.\.args\)/);
    assert.doesNotMatch(source, /@renamed/);
});

test("generated classes take their base from Carbon, never from an option", () =>
{
    const doc = { blueClass: "Fixture", cppClass: "Fixture", family: "eve", attributes: [] };
    const source = renderClassFile(deriveExpectedFields(doc), { js: true, doc });
    assert.match(source, /export class Fixture\s*\{/);
    assert.doesNotMatch(source, /CjsModel|runtime\/model/);

    const based = { ...doc, bases: [ "NativeBase" ] };
    const explicit = renderClassFile(deriveExpectedFields(based), { js: true, doc: based });
    assert.ok(explicit.includes("export class Fixture extends NativeBase"));
    assert.match(explicit, /import \{ NativeBase \} from "\.\/NativeBase\.js";/);
    const unresolved = renderClassFile(deriveExpectedFields(based), { js: true, doc: based, importFor: () => null });
    assert.match(unresolved, /export class Fixture\s*\{/);
    assert.match(unresolved, /\/\/ Review: NativeBase has no module to import from/);
});


test("glue takes the exposed name, or keeps its own where a C++ method of that name exists", () =>
{
    const doc = {
        family: "eve", blueClass: "FixtureGlue", cppClass: "FixtureGlue", blue: { exposures: [ { name: "FixtureGlue" } ], interfaces: [] },
        methods: [
            { blueName: "SetGeometryRes", target: "PySetGeometryRes", macro: "MAP_METHOD_AS_METHOD" },
            { blueName: "Register", target: "PyRegister", macro: "MAP_METHOD_AS_METHOD" }
        ]
    };
    const expected = deriveExpectedFields(doc);
    // Tr2Mesh.cpp:202-206: PySetGeometryRes clears the path, then calls the C++ SetGeometryRes.
    const source = renderClassFile(expected, { doc, js: true, cppMethods: new Set([ "SetGeometryRes" ]) });
    assert.ok(source.includes('[ be.METHOD, "SetGeometryRes", be.AS_METHOD, "PySetGeometryRes" ]'), source);
    assert.match(source, /\n  PySetGeometryRes\(\.\.\.args\)/);
    assert.ok(source.includes('[ be.METHOD, "Register", be.AS_METHOD ]'), source);
    assert.match(source, /@renamed PyRegister/);
});
