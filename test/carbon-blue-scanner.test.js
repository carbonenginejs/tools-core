import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const scannerPath = path.resolve(here, "../scripts/carbon-blue/convert.cjs");

// Requiring the scanner must not trigger a scan: main() is guarded behind
// require.main === module, so importing it for inspection is side-effect free.
const scanner = require(scannerPath);

test("scanner default paths resolve to the recovered scripts/carbon-blue tree", () =>
{
    assert.ok(path.isAbsolute(scanner.DEFAULT_CONFIG), "DEFAULT_CONFIG must be absolute");
    assert.ok(path.isAbsolute(scanner.DEFAULT_CLASS_REPORT), "DEFAULT_CLASS_REPORT must be absolute");

    assert.ok(
        scanner.DEFAULT_CONFIG.endsWith(path.join("scripts", "carbon-blue", "config", "default.json")),
        "DEFAULT_CONFIG must point at scripts/carbon-blue/config/default.json"
    );
    assert.ok(
        scanner.DEFAULT_CLASS_REPORT.endsWith(path.join("scripts", "carbon-blue", "reports", "classes-latest.json")),
        "DEFAULT_CLASS_REPORT must point at scripts/carbon-blue/reports/classes-latest.json"
    );

    // Anchored to the script directory, so the default config resolves the same
    // way regardless of the current working directory the scanner runs from.
    assert.ok(fs.existsSync(scanner.DEFAULT_CONFIG), "reconstructed default config must exist on disk");
});

test("scanner source retains no paths from the deleted build-tools tree", () =>
{
    const source = fs.readFileSync(scannerPath, "utf8");
    assert.ok(!source.includes("build-tools/carbon-blue"), "stale build-tools/carbon-blue paths must be gone");
});

test("recovered default config carries the reconstructed families and portable output layout", () =>
{
    const config = JSON.parse(fs.readFileSync(scanner.DEFAULT_CONFIG, "utf8"));

    assert.ok(Array.isArray(config.families) && config.families.length > 0, "families must be a non-empty array");
    assert.equal(config.carbonRoot, undefined, "default config must not contain a machine-local CarbonEngine path");

    // Report/output targets stay inside the scanner's own tree so a bare scan is
    // non-destructive and never writes format-carbon/src/schema.
    for (const key of ["reportPath", "markdownReportPath", "outputRoot", "schemaOutputRoot", "classOutputRoot", "classReportPath"])
    {
        assert.equal(typeof config[key], "string", `${key} must be a string`);
        assert.ok(config[key].startsWith("scripts/carbon-blue/"), `${key} must resolve under scripts/carbon-blue/`);
    }
});

test("an enum member named by an earlier member takes its value, and counting goes on from it", () =>
{
    // Shaped on ITr2Sprite2dRenderer.h:31-55.
    const parsed = scanner.__test.parseHeaderFile(`
        enum Tr2SpriteObjectEffect
        {
            TR2_SFX_NO_TEXTURE,
            TR2_SFX_FILL = TR2_SFX_NO_TEXTURE, // No texture - only vertex colors
            TR2_SFX_FILL_AA,
            TR2_SFX_ONE_TEXTURE = 32,
            TR2_SFX_COPY = TR2_SFX_ONE_TEXTURE,
            TR2_SFX_DOT,
            TR2_SFX_TWO_TEXTURES = 64,
            TR2_SFX_MODULATE = TR2_SFX_TWO_TEXTURES,
            TR2_SFX_MASK,
        };
    `, "ITr2Sprite2dRenderer.h");
    const values = parsed.enums.find(item => item.name === "Tr2SpriteObjectEffect").values.map(item => `${item.name}=${item.value}`);
    assert.deepEqual(values, [ "TR2_SFX_NO_TEXTURE=0", "TR2_SFX_FILL=0", "TR2_SFX_FILL_AA=1", "TR2_SFX_ONE_TEXTURE=32",
        "TR2_SFX_COPY=32", "TR2_SFX_DOT=33", "TR2_SFX_TWO_TEXTURES=64", "TR2_SFX_MODULATE=64", "TR2_SFX_MASK=65" ]);
});

test("inline methods are declared: a body on its own line, one right after an access specifier, a constructor with an initialiser list", () =>
{
    // Modeled on IBlueResMan.h:24-35, BlackWriter.h:24, AudManager.h:99 and ITr2DebugRenderer2.h:58-64.
    const parsed = scanner.__test.parseHeaderFile(`
        struct IBlueResManNotifications
        {
            virtual void OnResourceCreated( void* ) {}
            virtual void OnResourceFromCache( void* ) {}
        };
        class BlackWriter
        {
        public:
            const std::vector<std::string> GetStrings() { return m_strings; }
            int GetStateValue() const { return static_cast<int>( GetState() ); }
            BlackWriter()
                : m_x( 0 ),
                  m_y( 1 )
            {
            }
        };
    `, "BlackWriter.h");
    const methods = name => parsed.classes.find(item => item.name === name).methods.map(item => item.name);
    assert.deepEqual(methods("IBlueResManNotifications"), [ "OnResourceCreated", "OnResourceFromCache" ]);
    assert.deepEqual(methods("BlackWriter"), [ "GetStrings", "GetStateValue", "BlackWriter" ]);
});

test("only class-level lines are declarations: two inline methods on one line, never a statement in a body", () =>
{
    // Modeled on ITriEffectParameter.h:28-31, IEveShadowCaster.h:107-115 and BlueDict.h:65-76.
    const parsed = scanner.__test.parseHeaderFile(`
        BLUE_INTERFACE( ITriEffectResourceParameter ) :
            public ITriEffectParameter{
                virtual void OnAddedToMaterial( Tr2Material * material ){} virtual void OnRemovedFromMaterial( Tr2Material * material ){}
            };
        class TriShadowFrustum : public IEveShadowFrustum
        {
        public:
            TriShadowFrustum( const TriFrustum& shadow ) :
                m_shadow( shadow )
            {
            }
            void clear()
            {
                CcpAutoMutex lock( s_mutex );
                m_entries.push_back( p );
                CCP_ASSERT( m_entries.empty() );
            }
        };
    `, "IEveShadowCaster.h");
    const methods = name => parsed.classes.find(item => item.name === name).methods.map(item => item.name);
    assert.deepEqual(methods("ITriEffectResourceParameter"), [ "OnAddedToMaterial", "OnRemovedFromMaterial" ]);
    assert.deepEqual(methods("TriShadowFrustum"), [ "TriShadowFrustum", "clear" ]);
});

test("free functions are read by file: namespace scope and friends, not methods defined out of line", () =>
{
    // Modeled on BlueStatistics.cpp:34-79, Tr2BoneMatrixCurve.cpp:17-20 and SplineTunnelGroup.h:15-18.
    const found = scanner.__test.parseFreeFunctions(`
#include "StdAfx.h"
namespace
{
CcpMutex s_pythonZonesMutex( "BlueStatistics", "s_pythonZones" );
}

const CcpTelemetryCategory& BlueTelemetryZoneCategory()
{
    return s_category;
}

static bool CompareKeys( IRoot* context, Tr2MatrixKey* a, Tr2MatrixKey* b )
{
    return a->m_time < b->m_time;
}

struct SplineTunnelPoint
{
    friend bool operator==( const SplineTunnelPoint& a, const SplineTunnelPoint& b ) { return a.t == b.t; }
    void Member();
};

void Owner::Method( int a )
{
    if( a ) { Call( a ); }
}

Owner::~Owner()
{
}
`, "BlueStatistics.cpp");
    assert.deepEqual(found.map(item => [ item.name, item.line, item.kind ]), [
        [ "BlueTelemetryZoneCategory", 8, "definition" ],
        [ "CompareKeys", 13, "definition" ],
        [ "operator==", 20, "definition" ]
    ]);
});

test("a template's EXPOSURE_BEGIN_IMP block is the class its class id names", () =>
{
    // Modeled on BlueDict.h:283-326: the template exposes under GetDictClsid(), which is blue.Dict.
    const parsed = scanner.__test.parseBlueFile(`
        EXPOSE_TO_BLUE()
        {
            EXPOSURE_BEGIN_IMP( ClassDef, "", GetDictClsid() )
                MAP_INTERFACE( IBlueDict )
                MAP_METHOD( "clear", BlueDict<T>::PyClear, "Remove all items from the dictionary" )
            EXPOSURE_END()
        }
    `, "blueexposure/include/BlueDict.h");

    assert.deepEqual(parsed.classes.map(item => item.name), ["Dict"]);
    const rows = parsed.classes[0].rows.filter(row => row.kind === "METHOD");
    assert.deepEqual(rows.map(row => [ row.name, row.target ]), [ [ "clear", "BlueDict<T>::PyClear" ] ]);
});

test("MAPFLOATARRAYSIZE attributes are captured with iid, flags, and length", () =>
{
    // Modeled on EveEffectRoot2_Blue.cpp: MAPFLOATARRAYSIZE has a different
    // argument order than MAP_ATTRIBUTE (name, member, iid, desc, flags, size).
    const parsed = scanner.__test.parseBlueFile(`
        EXPOSURE_BEGIN( EveEffectRoot2, "" )
            MAP_ATTRIBUTE( "scaling", m_scaling, "", Be::READWRITE | Be::PERSIST )
            MAPFLOATARRAYSIZE( "boundingSphereCenter", m_boundingSphere, BlueDefaultIID, "The center of the minimum bounding sphere", Be::READWRITE | Be::PERSIST, 3 )
        EXPOSURE_END()
    `, "trinity/trinity/Eve/EveEffectRoot2_Blue.cpp");
    const classInfo = parsed.classes.find(item => item.name === "EveEffectRoot2");

    assert.ok(classInfo);
    assert.deepEqual(classInfo.attributes.map(attr => attr.name), ["scaling", "boundingSphereCenter"]);

    const floatArray = classInfo.attributes[1];
    assert.equal(floatArray.macro, "MAPFLOATARRAYSIZE");
    assert.equal(floatArray.member, "m_boundingSphere");
    assert.equal(floatArray.iid, "BlueDefaultIID");
    assert.equal(floatArray.description, "The center of the minimum bounding sphere");
    assert.deepEqual(floatArray.flags, ["READWRITE", "PERSIST"]);
    assert.equal(floatArray.length, 3);
    assert.equal(floatArray.chooser, null);
});

test("through-struct attribute members resolve without a stale attribute-member-not-found note", () =>
{
    // scanFamily flags an attribute-member-not-found review note exactly when
    // resolveAttributeFieldInfo returns null; a dotted member through an
    // embedded struct (the light classes' m_lightData surface) must resolve.
    const light = {
        name: "FixtureLight",
        bases: [],
        fields: [{ name: "m_lightData", type: "LightData" }]
    };
    const classMap = new Map([["FixtureLight", light]]);
    const resolve = scanner.__test.resolveAttributeFieldInfo;

    const through = resolve(light, { name: "position", member: "m_lightData.position" }, classMap);
    assert.ok(through, "dotted member must resolve through its embedded-struct root");
    assert.equal(through.field.name, "m_lightData");

    const missing = resolve(light, { name: "ghost", member: "m_ghost.position" }, classMap);
    assert.equal(missing, null, "a genuinely missing member root must still be flagged");
});

test("named nested structs do not leak their members into the containing class", () =>
{
    const parsed = scanner.__test.parseHeaderFile(`
        class AudGameObjResource
        {
        public:
            struct Orientation
            {
                Vector3 front;
                Vector3 top;
            };

            Vector3 m_position;
        };
    `, "audio/src/AudGameObjResource.h");
    const classInfo = parsed.classes.find(item => item.name === "AudGameObjResource");

    assert.ok(classInfo);
    assert.deepEqual(classInfo.fields.map(field => field.name), ["m_position"]);
});

test("a declaration that wraps its parameters over several lines is one method, and operators are recorded", () =>
{
    const parsed = scanner.__test.parseHeaderFile(`
        BLUE_INTERFACE( IWrapped ) :
            public IRoot
        {
            virtual void SetPivots(
                float _11, float _12,
                float _13 ) = 0;

            virtual Matrix* CopyMatrix(
                Matrix * in ) const = 0;

            Wrapped& operator=( Wrapped&& other );
            bool operator==( const Wrapped& other ) const;

            virtual void Single( int a ) = 0;
        };
    `, "include/IWrapped.h");
    const classInfo = parsed.classes.find(item => item.name === "IWrapped");

    assert.ok(classInfo);
    assert.deepEqual(classInfo.methods.map(method => method.name), ["SetPivots", "CopyMatrix", "operator=", "operator==", "Single"]);
    const wrapped = classInfo.methods.find(method => method.name === "SetPivots");
    assert.equal(wrapped.pureVirtual, true);
    assert.equal(wrapped.parameters.length, 3);
    assert.equal(classInfo.methods.find(method => method.name === "CopyMatrix").isConst, true);
});

test("header methods retain declaration owner and virtual contract metadata", () =>
{
    const parsed = scanner.__test.parseHeaderFile(`
        BLUE_INTERFACE( IFixtureRenderable ) :
            public IRoot
        {
        public:
            virtual bool IsVisible() const
            {
                return true;
            }
            virtual bool HasTransparentBatches() = 0;
            void Rebuild() override;
            int Count() const;
        };
    `, "trinity/trinity/IFixtureRenderable.h");
    const classInfo = parsed.classes.find(item => item.name === "IFixtureRenderable");

    assert.ok(classInfo);
    assert.equal(classInfo.declarationKind, "interface");
    assert.deepEqual(classInfo.fields, [], "inline method bodies must not produce fields");
    const byName = new Map(classInfo.methods.map(method => [method.name, method]));
    assert.deepEqual({
        declaredOn: byName.get("HasTransparentBatches").declaredOn,
        virtual: byName.get("HasTransparentBatches").virtual,
        pureVirtual: byName.get("HasTransparentBatches").pureVirtual
    }, {
        declaredOn: "IFixtureRenderable",
        virtual: true,
        pureVirtual: true
    });
    assert.equal(byName.get("Rebuild").virtual, true, "override is a virtual declaration");
    assert.equal(byName.get("Rebuild").pureVirtual, false);
    assert.equal(byName.get("Count").virtual, false);
    assert.equal(byName.get("Count").isConst, true);
});

test("EXPOSURE_CHAINTO records the Blue persistence parent per class", () =>
{
    const scanner = require(scannerPath);
    const parsed = scanner.__test.parseBlueFile(`
        EXPOSURE_BEGIN( Tr2Controller, "" )
            MAP_ATTRIBUTE( "name", m_name, "", Be::READWRITE | Be::PERSIST )
        EXPOSURE_CHAINTO( EveThrottleable )

        EXPOSURE_BEGIN( EveThrottleable, "" )
            MAP_ATTRIBUTE( "throttle", m_throttle, "", Be::READWRITE | Be::PERSIST )
        EXPOSURE_END()
    `, "trinity/trinity/Controllers/Tr2Controller_Blue.cpp");

    const chained = parsed.classes.find(item => item.name === "Tr2Controller");
    assert.ok(chained);
    assert.equal(chained.chainTo.name, "EveThrottleable");
    assert.equal(chained.chainTo.source, "trinity/trinity/Controllers/Tr2Controller_Blue.cpp");
    assert.equal(typeof chained.chainTo.line, "number");

    // EXPOSURE_END means no Blue persistence parent; the capture stays
    // absent/null rather than inheriting the previous class's chain.
    const ended = parsed.classes.find(item => item.name === "EveThrottleable");
    assert.ok(ended);
    assert.equal(ended.chainTo ?? null, null);
});

// A METHOD WITH AN INLINE BODY IS STILL A DECLARATION.
//
// The parser used to require a trailing semicolon, so anything written as
//
//     virtual void Update( float f )
//     {
//     }
//
// was dropped: it ends in `)`. Only pure virtuals and the same-line `{};` form
// survived. The cost was invisible and large - an interface whose methods all
// carry empty default bodies was recorded as having ONE method, and the schema,
// `carbon-class --check` and the runtime parity audit all believed it. Carbon
// uses the empty body to say "this exists and does nothing by default", which
// is exactly what a port needs to know.
test("methods with inline bodies are captured, not just pure virtuals", () =>
{
    const header = [
        "BLUE_INTERFACE( IExample ) :",
        "\tpublic IRoot",
        "{",
        "\tvirtual void Link( IRoot & owner )",
        "\t{",
        "\t}",
        "\tvirtual bool IsLinked() const = 0;",
        "\tvirtual void Update( float frequency )",
        "\t{",
        "\t}",
        "\tvirtual void AddChild( IRoot * child ){};",
        "};"
    ].join("\n");

    const parsed = scanner.__test.parseHeaderFile(header, "IExample.h");
    const target = (parsed.classes ?? parsed).find(entry => entry.name === "IExample");

    assert.ok(target, "the interface must be found");

    const names = target.methods.map(method => method.name);

    assert.deepEqual(
        names.sort(),
        [ "AddChild", "IsLinked", "Link", "Update" ],
        "every declaration counts, whatever its body"
    );

    const isLinked = target.methods.find(method => method.name === "IsLinked");
    const update = target.methods.find(method => method.name === "Update");

    assert.equal(isLinked.pureVirtual, true);
    assert.equal(update.pureVirtual, false, "a defaulted method is not pure virtual");
    assert.equal(update.virtual, true);
});

// A FIELD WHOSE DEFAULT IS A CALL IS NOT A METHOD.
//
// `Matrix transform = IdentityMatrix();` ends with a semicolon and contains
// parentheses, so it matched every test the parser applied and was emitted as a
// method named IdentityMatrix. That is how IEveSpaceObject2 came to list
// IdentityMatrix, Vector3 and Vector4 among its methods, and ITr2ControllerOwner
// to list GetRootObject - a call from inside another method's body.
test("a field default that calls a constructor is not read as a method", () =>
{
    const header = [
        "BLUE_CLASS( Example ) :",
        "\tpublic IRoot",
        "{",
        "\tMatrix transform = IdentityMatrix();",
        "\tVector4 shipData = Vector4( 0, 0, 0, 0 );",
        "\tvirtual void RealMethod( int value );",
        "};"
    ].join("\n");

    const parsed = scanner.__test.parseHeaderFile(header, "Example.h");
    const target = (parsed.classes ?? parsed).find(entry => entry.name === "Example");

    assert.ok(target, "the class must be found");

    const names = target.methods.map(method => method.name);

    assert.deepEqual(names, [ "RealMethod" ], "only the declaration is a method");
    assert.ok(!names.includes("IdentityMatrix"), "a field default is not a method");
    assert.ok(!names.includes("Vector4"), "a field default is not a method");
});


test("nested struct methods belong to the struct, including constructors and names shared with the owner", () =>
{
    const parsed = scanner.__test.parseHeaderFile(`
        class AtlasOwner
        {
        public:
            void Resize();
            void After();
        private:
            struct Atlas
            {
                Atlas();
                void Resize(int width);
                bool Reserve();
                void Drop();
            };
        };
    `, "AtlasOwner.h");
    const owner = parsed.classes.find(item => item.name === "AtlasOwner");
    const atlas = parsed.classes.find(item => item.name === "AtlasOwner.Atlas");
    assert.deepEqual(owner.methods.map(item => item.name), ["Resize", "After"]);
    assert.deepEqual(atlas.methods.map(item => item.name), ["Atlas", "Resize", "Reserve", "Drop"]);
    assert.ok(owner.methods.every(item => item.declaredOn === "AtlasOwner"));
    assert.ok(atlas.methods.every(item => item.declaredOn === "AtlasOwner.Atlas"));
    assert.equal(atlas.methods.find(item => item.name === "Reserve").line, 12);
});
