import assert from "node:assert/strict";
import test from "node:test";
import { deriveExpectedFields, renderClassFile } from "../src/schema/core/classTool.js";

// The emitter writes Carbon's rows into one define bag, flags as written, and each member's state as a JSDoc tag.

const field = (overrides) => ({
    name: "value", key: "value", role: "member", member: "m_value", cppType: "float", flags: [ "READWRITE", "PERSIST" ], macro: "MAP_ATTRIBUTE",
    chooser: null, kind: "float32", typeArg: null, enumType: null, enumQualifiedName: null, rotationLike: false, io: null, ioDecorators: [], editFlags: [],
    notify: false, default: { determinate: true, source: "schema", value: 0 }, notes: [], ...overrides
});
/** An exposed probe class: Blue maps it, so it takes a be.define bag. */
const PROBE_DOC = { cppClass: "Probe", blueClass: "Probe", blue: { exposures: [ { name: "Probe" } ], interfaces: [] } };
const render = (fields, methods = [], meta = {}, options = {}) =>
    renderClassFile({ fields, methods, meta: { className: "Probe", family: "probe", ...meta } }, { js: true, doc: PROBE_DOC, ...options });

test("an attribute row carries Carbon's flags as written and the JS key only when it differs from the exposed name", () =>
{
    const source = render([ field({}), field({ name: "damping", key: "_damping", flags: [ "READ", "NOTIFY" ] }) ]);
    assert.ok(source.includes('    [ be.ATTR, "value", be.READWRITE | be.PERSIST ],'), source);
    assert.ok(source.includes('    [ be.ATTR, "damping", be.READ | be.NOTIFY, "_damping" ]'), source);
    assert.match(source, /  @type\.float32\n  value = /);
    assert.match(source, /  @type\.float32\n  _damping = /);
    assert.doesNotMatch(source, /@be\.map|@meta\./);
});

test("a chooser row names the registered enum, and an indexed row names the element and its array member", () =>
{
    const source = render([
        field({ name: "font", key: "font", macro: "MAP_ATTRIBUTE_WITH_CHOOSER", flags: [ "READWRITE", "PERSIST", "ENUM" ], enumQualifiedName: "trinity.TriDebugFont" }),
        field({ name: "Primary", key: "materials", index: 0 })
    ]);
    assert.ok(source.includes('[ be.ATTR_CHOOSER, "font", be.READWRITE | be.PERSIST | be.ENUM, "trinity.TriDebugFont" ]'), source);
    assert.ok(source.includes('[ be.ATTR_INDEX, "Primary", be.READWRITE | be.PERSIST, 0, "materials" ]'), source);
});

test("property rows follow the macro, and each accessor is notImplemented in its JSDoc", () =>
{
    const source = render([
        field({ name: "level", key: "level", role: "property", macro: "MAP_PROPERTY_READONLY", flags: [ "READ" ] }),
        field({ name: "saved", key: "saved", role: "property", macro: "MAP_PROPERTY_PERSISTED", flags: [ "READWRITE", "PERSIST" ] }),
        field({ name: "free", key: "free", role: "property", macro: "MAP_PROPERTY", flags: [ "READWRITE" ] })
    ]);
    assert.ok(source.includes('[ be.PROP_RO, "level" ]'), source);
    assert.ok(source.includes('[ be.PROP_PERSISTED, "saved" ]'), source);
    assert.ok(source.includes('[ be.PROP, "free" ]'), source);
    assert.match(source, / \* @notImplemented\n   \*\/\n  @type\.float32\n  get level/);
});

test("method rows follow the macro; a C++ method keeps its Carbon name; an interface method carries no row", () =>
{
    const source = render([], [
        { name: "Reset", target: "Reset", macro: "MAP_METHOD_AND_WRAP", parameters: [] },
        { name: "Seek", target: "Seek", macro: "MAP_METHOD", parameters: [] },
        { name: "Run", target: "Run", macro: "MAP_METHOD_AND_WRAP_OPTIONAL_ARGS", numOptional: 2, parameters: [] },
        { name: "Place", target: "SetPosition", macro: "MAP_METHOD", parameters: [] },
        { name: "Register", target: "PyRegister", macro: "MAP_METHOD_AND_WRAP", parameters: [] },
        { name: "Pure", target: "Pure", interface: "IProbe", parameters: [] }
    ]);
    assert.ok(source.includes('[ be.METHOD, "Reset", be.WRAP ]'), source);
    assert.ok(source.includes('[ be.METHOD, "Seek" ]'), source);
    assert.ok(source.includes('[ be.METHOD, "Run", be.WRAP_OPTIONAL_ARGS, 2 ]'), source);
    // The row maps the exposed name to the C++ method; plain MAP_METHOD holds its mode's place with undefined.
    assert.ok(source.includes('[ be.METHOD, "Place", undefined, "SetPosition" ]'), source);
    assert.match(source, /\n  SetPosition\(\.\.\.args\)/);
    // Python glue takes the exposed name, and its JSDoc names Carbon's.
    assert.ok(source.includes('[ be.METHOD, "Register", be.WRAP ]'), source);
    assert.match(source, / \* @notImplemented\n   \* @renamed PyRegister\n   \*\/\n  Register\(\.\.\.args\)/);
    assert.match(source, / \* @notImplemented\n   \*\/\n  Reset\(/);
    // Carbon always writes the count; without it from the schema or the scan's rows the row cannot be written.
    assert.throws(() => render([], [ { name: "Run", target: "Run", macro: "MAP_METHOD_AND_WRAP_OPTIONAL_ARGS", parameters: [] } ]), /numOptional/);
    assert.match(source, / \* @notImplemented\n   \*\/\n  Pure\(/);
    assert.doesNotMatch(source, /"Pure"/);
});

test("rows a block maps for members a base exposes are rows of the bag", () =>
{
    const source = render([], [], { inheritedRows: [
        { kind: "method", macro: "MAP_METHOD_AND_WRAP", name: "RebuildLocalTransform" },
        { kind: "property", macro: "MAP_PROPERTY_READONLY", name: "partTag" },
        { kind: "attribute", macro: "MAP_ATTRIBUTE", name: "animationOwner", flags: [ "READ" ] }
    ] });
    assert.ok(source.includes([
        "  members: [",
        '    [ be.METHOD, "RebuildLocalTransform", be.WRAP ],',
        '    [ be.PROP_RO, "partTag" ],',
        '    [ be.ATTR, "animationOwner", be.READ ]',
        "  ]"
    ].join("\n")), source);
});

test("with the scan's rows, the bag follows Carbon's order and takes a count the schema lacks", () =>
{
    const exposureRows = [
        { kind: "METHOD", name: "Run", numOptional: 1 },
        { kind: "ATTR", name: "value" },
        { kind: "ICACHEABLE", name: null },
        { kind: "PROP", name: "level" }
    ];
    const source = render(
        [ field({}), field({ name: "level", key: "level", role: "property", macro: "MAP_PROPERTY_READONLY", flags: [ "READ" ] }) ],
        [ { name: "Run", target: "Run", macro: "MAP_METHOD_AND_WRAP_OPTIONAL_ARGS", parameters: [] } ],
        {}, { exposureRows });
    assert.ok(source.includes([
        "  members: [",
        '    [ be.METHOD, "Run", be.WRAP_OPTIONAL_ARGS, 1 ],',
        '    [ be.ATTR, "value", be.READWRITE | be.PERSIST ],',
        "    [ be.ICACHEABLE_METHODS ],",
        '    [ be.PROP_RO, "level" ]',
        "  ]"
    ].join("\n")), source);
});

test("Python construction has no row and no method", () =>
{
    const source = render([], [
        { name: "__init__", blueName: "__init__", target: "Py__init__", macro: "MAP_METHOD_AND_WRAP_OPTIONAL_ARGS", numOptional: 1, parameters: [] },
        { name: "Start", target: "Start", macro: "MAP_METHOD_AND_WRAP", parameters: [] }
    ]);
    assert.doesNotMatch(source, /__init__/);
    assert.ok(source.includes('[ be.METHOD, "Start", be.WRAP ]'), source);
});

test("a raw pointer member is weak, a BluePtr or XPtr member is a counted reference", () =>
{
    const doc = { family: "probe", blueClass: "Pointers", cppClass: "Pointers", attributes: [
        { blueName: "raw", member: "m_raw", cppType: "Target*", flags: [ "READ" ], black: { beType: "IROOTPTR", wireType: "objectRef", cppType: "Target*" } },
        { blueName: "counted", member: "m_counted", cppType: "TargetPtr", flags: [ "READ" ], black: { beType: "IROOTPTR", wireType: "objectRef", cppType: "TargetPtr" } }
    ] };
    const kinds = Object.fromEntries(deriveExpectedFields(doc).fields.map(item => [ item.name, item.kind ]));
    assert.deepEqual(kinds, { raw: "rootWeak", counted: "rootRef" });
});

test("a class Carbon derives from IRoot lists it in inherit, and a class Blue does not expose takes meta.define and @carbon", () =>
{
    const doc = { family: "probe", blueClass: "Direct", cppClass: "Direct", bases: [ "IRoot" ], blue: { exposures: [ { name: "Direct" } ], interfaces: [ { name: "Direct" } ] } };
    assert.ok(renderClassFile(deriveExpectedFields(doc), { js: true, doc }).includes('@be.define({\n  name: "Direct",\n  inherit: [ IRoot ],\n  members: []\n})\nexport class Direct extends IRoot'));
    const hidden = { family: "probe", blueClass: "Hidden", cppClass: "Hidden", bases: [ "IRoot" ], blue: { exposures: [], interfaces: [] } };
    const source = renderClassFile(deriveExpectedFields(hidden), { js: true, doc: hidden });
    assert.match(source, / \* @carbon\n \*\/\n@meta\.define\(\{\n  name: "Hidden",\n  carbon: "Hidden",\n  inherit: \[ IRoot \]\n\}\)\nexport class Hidden extends IRoot/);
    assert.match(source, /import \{ meta \} from "@carbonenginejs\/runtime\/schema";/);
});

test("@type.enum carries the registered enum name", () =>
{
    const source = render([ field({ name: "font", key: "font", kind: "int32", enumType: "TriDebugFont", enumRegisteredName: "trinity.TriDebugFont",
        macro: "MAP_ATTRIBUTE_WITH_CHOOSER", flags: [ "READWRITE", "ENUM" ] }) ]);
    assert.match(source, /@type\.enum\("trinity\.TriDebugFont"\)/);
    assert.ok(source.includes('[ be.ATTR_CHOOSER, "font", be.READWRITE | be.ENUM, "trinity.TriDebugFont" ]'), source);
});

test("glue that takes or returns a PyObject is an exposed method to port, notImplemented like any other", () =>
{
    // Tr2Sprite2dPolygon_Blue.cpp:401-445: "AppendTriangles" maps PyAppendTriangles( PyObject* self, PyObject* args ).
    const source = render([], [
        { name: "AppendTriangles", target: "PyAppendTriangles", macro: "MAP_METHOD_AND_WRAP", returnType: "PyObject*",
            parameters: [ { type: "PyObject*", name: "self" }, { type: "PyObject*", name: "args" } ] },
        { name: "IsReady", target: "IsReady", macro: "MAP_METHOD_AND_WRAP", returnType: "bool", parameters: [ { type: "PyObject*", name: "arg" } ] },
        { name: "Reset", target: "Reset", macro: "MAP_METHOD_AND_WRAP", returnType: "void", parameters: [] }
    ]);
    assert.ok(!source.includes("@notSupported"), source);
    assert.match(source, / \* @notImplemented\n   \* @renamed PyAppendTriangles\n   \*\/\n  AppendTriangles\(\.\.\.args\)\n  \{\n    throw new Error/);
    assert.match(source, / \* @notImplemented\n   \*\/\n  IsReady\(\.\.\.args\)\n  \{\n    throw new Error/);
    assert.match(source, / \* @notImplemented\n   \*\/\n  Reset\(\.\.\.args\)\n  \{\n    throw new Error/);
});
