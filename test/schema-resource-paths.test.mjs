import assert from "node:assert/strict";
import test from "node:test";
import { deriveExpectedFields, renderClassFile } from "../src/schema/core/classTool.js";

test("resource semantics survive C++ and Black string storage without changing authored defaults", () =>
{
    // A std::wstring path is wpath: the wide string table, with path's meaning.
    for (const [cppType, wireType, kind] of [["std::string", null, "path"], ["BlueSharedString", "stringRef", "path"], ["std::wstring", "wstringRef", "wpath"]])
    {
        const doc = { blueClass: "Tr2Mesh", cppClass: "Tr2Mesh", blue: { exposures: [ { name: "Tr2Mesh" } ], interfaces: [] }, attributes: [{
            blueName: "geometryResPath", member: "m_geometryResPath", cppType,
            flags: ["READWRITE", "PERSIST", "NOTIFY"],
            default: { kind: "string", json: "Res:/Authored/Mixed.GR2" },
            ...(wireType ? { black: { wireType, cppType } } : {})
        }] };
        const before = structuredClone(doc);
        const expected = deriveExpectedFields(doc);
        const field = expected.fields[0];
        assert.equal(field.kind, kind);
        assert.equal(field.cppType, cppType);
        assert.equal(field.default.value, "Res:/Authored/Mixed.GR2");
        const emitted = renderClassFile(expected, { js: true, doc });
        assert.match(emitted, new RegExp(`@type\\.${kind}\\b`));
        assert.match(emitted, /\[ be\.ATTR, "geometryResPath", be\.[A-Z| .a-z]*NOTIFY/);
        assert.match(emitted, /\[ be\.ATTR, "geometryResPath", be\.[A-Z| .a-z]*PERSIST/);
        assert.match(emitted, /geometryResPath = "Res:\/Authored\/Mixed\.GR2";/);
        assert.deepEqual(doc, before, "projection cannot rewrite source wire/default evidence");
    }
});

test("resource classification uses declaration owner and exposed name, including inherited accessors", () =>
{
    const doc = { blueClass: "ChildMesh", cppClass: "ChildMesh", attributes: [{
        blueName: "geometryResPath", member: "m_nativeGeometryName", cppType: "std::string",
        declaredOn: "Tr2Mesh", flags: ["PERSIST"]
    }], properties: [{
        blueName: "resourcePath", getter: "GetResourcePath", cppType: "std::string",
        declaredOn: "TriTextureParameter", flags: ["READWRITE"]
    }] };
    const fields = deriveExpectedFields(doc, { includeInherited: true }).fields;
    assert.deepEqual(fields.map(({ name, kind }) => [name, kind]), [
        ["geometryResPath", "path"], ["resourcePath", "path"]
    ]);
    const unrelated = deriveExpectedFields({ blueClass: "Unrelated", attributes: [
        { blueName: "geometryResPath", cppType: "std::string" },
        { blueName: "texturePath", cppType: "std::string" }
    ] });
    assert.deepEqual(unrelated.fields.map(f => f.kind), ["string", "string"]);
});

test("logical paths, relative fragments, unknown members and non-string storage keep their types", () =>
{
    for (const [owner, member, cppType, kind] of [
        ["AudSettings", "essentialPath", "std::string", "string"],
        ["Tr2ActionAnimateValue", "path", "std::string", "string"],
        ["Tr2DynamicBinding", "sourceObjectPath", "std::string", "string"],
        ["paperDoll.AvatarPartMetaData", "alternativeTextureSourcePath", "std::string", "string"],
        ["Tr2Mesh", "unknownPath", "std::string", "string"],
        ["Tr2Mesh", "geometryResPath", "uint32_t", "uint32"]
    ])
    {
        const expected = deriveExpectedFields({ blueClass: owner, attributes: [{ blueName: member, cppType }] });
        assert.equal(expected.fields[0].kind, kind, `${owner}.${member}`);
    }
});
