// carbon-class core — schema-driven runtime-class checker/emitter.
//
// Pure ESM module (no process.exit, no console). All functions are deterministic and
// throw Error objects carrying a `.code` for the CLI to map to exit codes:
//   - "schema-doc-missing" / "schema-doc-ambiguous" -> exit 3
//   - "class-file-unparseable"                       -> exit 4
// Everything else (usage) is handled by the CLI layer.
//
// See format-carbon carbon-class SPEC Part B. C++ spelling, IO/type and default
// mappings are owned by this emitter; they are not runtime conversion APIs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isResourcePathMember } from "./schemaResourcePaths.js";
import { normalizeSchemaClassPurpose } from "./schemaClassPurposes.js";
import { compareLineage, compareOverloads, createSchemaDocResolver, deriveCarbonLineage, deriveOverloadSets, parseClassLineage, resolveJsChain } from "./lineage.js";

export { compareLineage, compareOverloads, createSchemaDocResolver, deriveCarbonLineage, deriveOverloadSets, parseClassLineage, resolveJsChain };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SCHEMA_ROOT = path.resolve(HERE, "..", "schema");

// Full @type.* kind list from runtime/src/blue/exposure/type.js (excluding class-level `define`).
export const KNOWN_TYPE_KINDS = new Set([
    "array", "boolean", "color", "expression", "float32", "float64",
    "int8", "int16", "int32", "int64", "list", "mat3", "mat4", "map",
    "path", "quat", "rawStruct", "root", "rootRef", "set", "string", "structList",
    "typedArray", "uint8", "uint16", "uint32", "uint64", "unknown",
    "vec2", "vec3", "vec4", "rootWeak", "wpath", "wstring"
]);

export const KNOWN_IO_KINDS = new Set([
    "hidden", "none", "notify", "owned", "persist", "persistOnly", "read",
    "readwrite", "reference", "rpersist", "write"
]);

const IDENTITY_MAT3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const IDENTITY_MAT4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const TYPE_DEFAULT = {
    boolean: false,
    string: "", wstring: "", path: "", wpath: "", expression: "",
    float32: 0, float64: 0,
    int8: 0, int16: 0, int32: 0, int64: 0,
    uint8: 0, uint16: 0, uint32: 0, uint64: 0,
    vec2: [0, 0], vec3: [0, 0, 0], vec4: [0, 0, 0, 0], color: [0, 0, 0, 0],
    quat: [0, 0, 0, 1], mat3: IDENTITY_MAT3, mat4: IDENTITY_MAT4,
    list: [], array: [], structList: [], map: { __container: "map" }, set: { __container: "set" },
    rootRef: null, rootWeak: null, struct: null, rawStruct: null, typedArray: null, unknown: null
};

// Source-backed named constants used in constructor defaults. Keep this list
// intentionally bounded; it is not a C++ expression evaluator.
const CPP_DEFAULT_VALUE_OVERRIDES = Object.freeze({
    "Tr2LightManager::FLAG_DEFAULT": 1,
    "EveSOFDataHullBuildFilter::DEFAULT_FILTER": 0xffffffff
});

// The current Carbon scan can collapse same-named nested enums into an
// unqualified catalog entry, and it can omit enums that no field references.
// Keep these owner-specific shapes source-backed until the scan preserves them.
function sourceEnum(values)
{
    return Object.freeze(values.map(([name, value]) => Object.freeze({ name, value })));
}

// Shared enum vocabularies which are consumed by class decorators but are not
// reliably present in the current Carbon scan. These mirror the maintained
// combined-runtime Trinity/global definitions (and Carbon's Topology enum) without
// introducing a package dependency from the schema authority back to a runtime
// consumer. Scanner entries still take precedence whenever they resolve to one
// qualified declaration.
const SOURCE_SHARED_ENUM_OVERRIDES = Object.freeze({
    Tr2CurveExtrapolation: sourceEnum([
        ["CLAMP", 0], ["CYCLE", 1], ["MIRROR", 2], ["LINEAR", 3]
    ]),
    Tr2CurveVector3LerpKeyInterpolation: sourceEnum([
        ["LINEAR", 1], ["HERMITE", 2]
    ]),
    Tr2FollowCurveKeyInterpolation: sourceEnum([
        ["CONSTANT", 0], ["LINEAR", 1], ["HERMITE", 2]
    ]),
    TRIEXTRAPOLATION: sourceEnum([
        ["NONE", 0], ["CONSTANT", 1], ["GRADIENT", 2], ["CYCLE", 3]
    ]),
    TextureFilter: sourceEnum([
        ["TF_NONE", 0], ["TF_POINT", 1], ["TF_LINEAR", 2],
        ["TF_ANISOTROPIC", 3], ["TF_COMPARISON", 0x80]
    ]),
    TextureAddressMode: sourceEnum([
        ["TA_WRAP", 1], ["TA_MIRROR", 2], ["TA_CLAMP", 3],
        ["TA_BORDER", 4], ["TA_MIRROR_ONCE", 5]
    ]),
    SwapEffect: sourceEnum([
        ["SWAP_EFFECT_DISCARD", 0], ["SWAP_EFFECT_SEQUENTIAL", 1]
    ]),
    PresentInterval: sourceEnum([
        ["PRESENT_INTERVAL_IMMEDIATE", 0], ["PRESENT_INTERVAL_ONE", 1]
    ]),
    RenderState: sourceEnum([
        ["RS_ZENABLE", 7], ["RS_FILLMODE", 8], ["RS_SHADEMODE", 9],
        ["RS_ZWRITEENABLE", 14], ["RS_ALPHATESTENABLE", 15], ["RS_LASTPIXEL", 16],
        ["RS_SRCBLEND", 19], ["RS_DESTBLEND", 20], ["RS_CULLMODE", 22],
        ["RS_ZFUNC", 23], ["RS_ALPHAREF", 24], ["RS_ALPHAFUNC", 25],
        ["RS_DITHERENABLE", 26], ["RS_ALPHABLENDENABLE", 27], ["RS_FOGENABLE", 28],
        ["RS_SPECULARENABLE", 29], ["RS_FOGCOLOR", 34], ["RS_FOGTABLEMODE", 35],
        ["RS_FOGSTART", 36], ["RS_FOGEND", 37], ["RS_FOGDENSITY", 38],
        ["RS_ZBIAS", 47], ["RS_RANGEFOGENABLE", 48], ["RS_STENCILENABLE", 52],
        ["RS_STENCILFAIL", 53], ["RS_STENCILZFAIL", 54], ["RS_STENCILPASS", 55],
        ["RS_STENCILFUNC", 56], ["RS_STENCILREF", 57], ["RS_STENCILMASK", 58],
        ["RS_STENCILWRITEMASK", 59], ["RS_TEXTUREFACTOR", 60], ["RS_DEPTH_CLIP_ENABLE", 61],
        ["RS_WRAP0", 128], ["RS_WRAP1", 129], ["RS_WRAP2", 130], ["RS_WRAP3", 131],
        ["RS_WRAP4", 132], ["RS_WRAP5", 133], ["RS_WRAP6", 134], ["RS_WRAP7", 135],
        ["RS_CLIPPING", 136], ["RS_LIGHTING", 137], ["RS_AMBIENT", 139],
        ["RS_FOGVERTEXMODE", 140], ["RS_COLORVERTEX", 141], ["RS_LOCALVIEWER", 142],
        ["RS_NORMALIZENORMALS", 143], ["RS_DIFFUSEMATERIALSOURCE", 145],
        ["RS_SPECULARMATERIALSOURCE", 146], ["RS_AMBIENTMATERIALSOURCE", 147],
        ["RS_EMISSIVEMATERIALSOURCE", 148], ["RS_VERTEXBLEND", 151],
        ["RS_CLIPPLANEENABLE", 152], ["RS_POINTSIZE", 154], ["RS_POINTSIZE_MIN", 155],
        ["RS_POINTSPRITEENABLE", 156], ["RS_POINTSCALEENABLE", 157],
        ["RS_POINTSCALE_A", 158], ["RS_POINTSCALE_B", 159], ["RS_POINTSCALE_C", 160],
        ["RS_MULTISAMPLEANTIALIAS", 161], ["RS_MULTISAMPLEMASK", 162],
        ["RS_PATCHEDGESTYLE", 163], ["RS_DEBUGMONITORTOKEN", 165],
        ["RS_POINTSIZE_MAX", 166], ["RS_INDEXEDVERTEXBLENDENABLE", 167],
        ["RS_COLORWRITEENABLE", 168], ["RS_TWEENFACTOR", 170], ["RS_BLENDOP", 171],
        ["RS_POSITIONDEGREE", 172], ["RS_NORMALDEGREE", 173],
        ["RS_SLOPESCALEDEPTHBIAS", 175], ["RS_ANTIALIASEDLINEENABLE", 176],
        ["RS_MINTESSELLATIONLEVEL", 178], ["RS_MAXTESSELLATIONLEVEL", 179],
        ["RS_ADAPTIVETESS_X", 180], ["RS_ADAPTIVETESS_Y", 181],
        ["RS_ADAPTIVETESS_Z", 182], ["RS_ADAPTIVETESS_W", 183],
        ["RS_ENABLEADAPTIVETESSELLATION", 184], ["RS_TWOSIDEDSTENCILMODE", 185],
        ["RS_CCW_STENCILFAIL", 186], ["RS_CCW_STENCILZFAIL", 187],
        ["RS_CCW_STENCILPASS", 188], ["RS_CCW_STENCILFUNC", 189],
        ["RS_COLORWRITEENABLE1", 190], ["RS_COLORWRITEENABLE2", 191],
        ["RS_COLORWRITEENABLE3", 192], ["RS_BLENDFACTOR", 193],
        ["RS_SRGBWRITEENABLE", 194], ["RS_DEPTHBIAS", 195],
        ["RS_WRAP8", 198], ["RS_WRAP9", 199], ["RS_WRAP10", 200], ["RS_WRAP11", 201],
        ["RS_WRAP12", 202], ["RS_WRAP13", 203], ["RS_WRAP14", 204], ["RS_WRAP15", 205],
        ["RS_SEPARATEALPHABLENDENABLE", 206], ["RS_SRCBLENDALPHA", 207],
        ["RS_DESTBLENDALPHA", 208], ["RS_BLENDOPALPHA", 209],
        ["RS_MAX_STATE", 210], ["RS_FORCE_DWORD", 0]
    ]),
    Tr2CpuUsage: sourceEnum([
        ["NONE", 0], ["READ", 1], ["WRITE", 2], ["READ_OFTEN", 5],
        ["WRITE_OFTEN", 10], ["NON_SYNCRONIZED_WRITE", 16]
    ]),
    Tr2GpuUsage: sourceEnum([
        ["NONE", 0], ["VERTEX_BUFFER", 1], ["INDEX_BUFFER", 2],
        ["RENDER_TARGET", 4], ["DEPTH_STENCIL", 8], ["SHADER_RESOURCE", 16],
        ["UNORDERED_ACCESS", 32], ["COPY_DESTINATION", 64],
        ["DRAW_INDIRECT_ARGS", 128], ["ACCELERATION_STRUCTURE", 256], ["SHARED", 512]
    ]),
    Tr2WindowMode: sourceEnum([
        ["FULL_SCREEN", 0], ["WINDOWED", 1], ["FIXED_WINDOW", 2]
    ]),
    Tr2WindowShowState: sourceEnum([
        ["NORMAL", 0], ["MAXIMIZED", 1], ["MINIMIZED", 2]
    ]),
    Tr2ImeState_MacOS: sourceEnum([
        ["DISABLED", 0], ["READY", 1], ["BLOCKING", 2]
    ]),
    TRIOPERATOR: sourceEnum([
        ["TRIOP_MULTIPLY", 0], ["TRIOP_ADD", 1], ["TRIOP_AVERAGE", 2]
    ]),
    TRITRANSFORMBASE: sourceEnum([
        ["TRITB_OBJECT", 0], ["TRITB_CAMERA_ROTATION", 1],
        ["TRITB_CAMERA_TRANSLATION", 2], ["TRITB_CAMERA", 3],
        ["TRITB_CAMERA_ROTATION_ALIGNED", 4], ["TRITB_FIXED", 5],
        ["TRITB_CAMERA_ROTATION_FALLOFF", 6],
        ["TRITB_CAMERA_ROTATION_ALIGNED_SYMMETRY", 7],
        ["TRITB_CAMERA_ROTATION_FALLOFF_SYMMETRY", 8], ["TRITB_BOOSTER", 9],
        ["TRITB_SIMPLE_HALO", 10], ["TRITB_SIMPLE_HALO_SYMMETRY", 11],
        ["TRITB_BOOSTER_FALLOFF", 12], ["TRITB_WORLD", 13],
        ["TRITB_SIMPLE_HALO_FALLOFF", 14], ["TRITB_SIMPLE_SPRITE", 15],
        ["TRITB_SIMPLE_SPRITE_FALLOFF", 16], ["TRITB_SIMPLE_SPRITE_CONSTANT", 17]
    ]),
    Topology: sourceEnum([
        ["TOP_INVALID", 0], ["TOP_TRIANGLES", 1], ["TOP_TRIANGLE_STRIP", 2],
        ["TOP_TRIANGLE_FAN", 3], ["TOP_LINES", 4], ["TOP_LINE_STRIP", 5],
        ["TOP_POINTS", 6], ["TOP_MAX_TOPOLOGY", 7]
    ])
});

// External-library enums with generic short names are intentionally scoped to
// the consuming Carbon class. A global `Quality` fallback would incorrectly
// bind unrelated PostProcess quality vocabularies.
const SOURCE_REFERENCED_ENUM_OVERRIDES = Object.freeze({
    // imagetools/EnumRegistry_Blue.cpp and NVTT 2.1 nvtt::Quality.
    CompressionOptions: Object.freeze({
        Quality: sourceEnum([
            ["FASTEST", 0], ["NORMAL", 1], ["PRODUCTION", 2], ["HIGHEST", 3]
        ])
    }),
    // OpenVDB v10.0.0 (Carbon's pinned be0e7a7) nanovdb::GridType.
    NanoVDBGridMetadata: Object.freeze({
        GridType: sourceEnum([
            ["Unknown", 0], ["Float", 1], ["Double", 2], ["Int16", 3],
            ["Int32", 4], ["Int64", 5], ["Vec3f", 6], ["Vec3d", 7],
            ["Mask", 8], ["Half", 9], ["UInt32", 10], ["Boolean", 11],
            ["RGBA8", 12], ["Fp4", 13], ["Fp8", 14], ["Fp16", 15],
            ["FpN", 16], ["Vec4f", 17], ["Vec4d", 18], ["End", 19]
        ])
    })
});

const SOURCE_OWNED_ENUM_OVERRIDES = Object.freeze({
    // trinity/trinity/Eve/Turret/EveTurretTarget.h namespace ImpactBehaviour::Type
    EveTurretSet: Object.freeze({
        ImpactBehaviour: Object.freeze([
            Object.freeze({ name: "DAMAGE_LOCATOR", value: 0 }),
            Object.freeze({ name: "SHIELD_ELLIPSOID", value: 1 }),
            Object.freeze({ name: "CENTER", value: 2 })
        ])
    }),
    EveTurretTarget: Object.freeze({
        ImpactBehaviour: Object.freeze([
            Object.freeze({ name: "DAMAGE_LOCATOR", value: 0 }),
            Object.freeze({ name: "SHIELD_ELLIPSOID", value: 1 }),
            Object.freeze({ name: "CENTER", value: 2 })
        ])
    }),
    // trinity/trinity/Curves/Tr2Curve.h enum Tr2CurveExtrapolation
    Tr2CurveScalarDefinition: Object.freeze({
        Tr2CurveExtrapolation: Object.freeze([
            Object.freeze({ name: "CLAMP", value: 0 }),
            Object.freeze({ name: "CYCLE", value: 1 }),
            Object.freeze({ name: "MIRROR", value: 2 }),
            Object.freeze({ name: "LINEAR", value: 3 })
        ])
    }),
    EveChildContainer: Object.freeze({
        DisplayQualityModifier: Object.freeze([
            Object.freeze({ name: "ONLY_REFLECTIONS", value: 6 }),
            Object.freeze({ name: "SHADER_ALL", value: 5 }),
            Object.freeze({ name: "SHADER_HIGHMID", value: 3 }),
            Object.freeze({ name: "SHADER_LOWMID", value: 1 }),
            Object.freeze({ name: "SHADER_HIGH", value: 4 }),
            Object.freeze({ name: "SHADER_MED", value: 2 }),
            Object.freeze({ name: "SHADER_LOW", value: 0 })
        ])
    }),
    EveSOFDataInstancedMesh: Object.freeze({
        DisplayQualityModifier: Object.freeze([
            Object.freeze({ name: "SHADER_ALL", value: 5 }),
            Object.freeze({ name: "SHADER_HIGHMID", value: 3 }),
            Object.freeze({ name: "SHADER_LOWMID", value: 1 }),
            Object.freeze({ name: "SHADER_HIGH", value: 4 }),
            Object.freeze({ name: "SHADER_MED", value: 2 }),
            Object.freeze({ name: "SHADER_LOW", value: 0 })
        ])
    }),
    EveSOFDataHullExtensionPlacementDistributionMapGraphicSettings: Object.freeze({
        DisplayQualityModifier: Object.freeze([
            Object.freeze({ name: "ONLY_REFLECTIONS", value: 6 }),
            Object.freeze({ name: "SHADER_ALL", value: 5 }),
            Object.freeze({ name: "SHADER_HIGHMID", value: 3 }),
            Object.freeze({ name: "SHADER_LOWMID", value: 1 }),
            Object.freeze({ name: "SHADER_HIGH", value: 4 }),
            Object.freeze({ name: "SHADER_MED", value: 2 }),
            Object.freeze({ name: "SHADER_LOW", value: 0 })
        ])
    }),
    EveSOFDataArea: Object.freeze({
        AreaType: sourceEnum([
            ["TYPE_PRIMARY", 0],
            ["TYPE_GLASS", 1],
            ["TYPE_SAILS", 2],
            ["TYPE_REACTOR", 3],
            ["TYPE_DARKHULL", 4],
            ["TYPE_WRECK", 5],
            ["TYPE_ROCK", 6],
            ["TYPE_MONUMENT", 7],
            ["TYPE_ORNAMENT", 8],
            ["TYPE_SIMPLEPRIMARY", 9],
            ["TYPE_TURRET", 10],
            ["TYPE_MAX", 11],
            ["TYPE_NO_OVERWRITE", 11]
        ])
    }),
    EveSOFDataAreaMaterial: Object.freeze({
        MaterialType: sourceEnum([
            ["MATERIAL1", 0],
            ["MATERIAL2", 1],
            ["MATERIAL3", 2],
            ["MATERIAL4", 3],
            ["MATERIAL_MAX", 4]
        ])
    }),
    EveSOFDataFactionColorSet: Object.freeze({
        ColorType: sourceEnum([
            ["TYPE_PRIMARY", 0],
            ["TYPE_SECONDARY", 1],
            ["TYPE_TERTIARY", 2],
            ["TYPE_BLACK", 3],
            ["TYPE_WHITE", 4],
            ["TYPE_YELLOW", 5],
            ["TYPE_ORANGE", 6],
            ["TYPE_RED", 7],
            ["TYPE_BLUE", 8],
            ["TYPE_GREEN", 9],
            ["TYPE_CYAN", 10],
            ["TYPE_FIRE", 11],
            ["TYPE_HULL", 12],
            ["TYPE_GLASS", 13],
            ["TYPE_REACTOR", 14],
            ["TYPE_DARKHULL", 15],
            ["TYPE_BOOSTER", 16],
            ["TYPE_KILLMARK", 17],
            ["TYPE_PRIMARY_LIGHT", 18],
            ["TYPE_SECONDARY_LIGHT", 19],
            ["TYPE_TERTIARY_LIGHT", 20],
            ["TYPE_WHITE_LIGHT", 21],
            ["TYPE_PRIMARY_HOLOGRAM", 22],
            ["TYPE_SECONDARY_HOLOGRAM", 23],
            ["TYPE_TERTIARY_HOLOGRAM", 24],
            ["TYPE_STATE_0", 25],
            ["TYPE_STATE_1", 26],
            ["TYPE_STATE_2", 27],
            ["TYPE_STATE_3", 28],
            ["TYPE_STATE_VULNERABLE", 29],
            ["TYPE_STATE_INVULNERABLE", 30],
            ["TYPE_PRIMARY_FORCEFIELD", 31],
            ["TYPE_SECONDARY_FORCEFIELD", 32],
            ["TYPE_PRIMARY_BANNER", 33],
            ["TYPE_PRIMARY_FX", 34],
            ["TYPE_SECONDARY_FX", 35],
            ["TYPE_PRIMARY_SPOTLIGHT", 36],
            ["TYPE_SECONDARY_SPOTLIGHT", 37],
            ["TYPE_TERTIARY_SPOTLIGHT", 38],
            ["TYPE_PRIMARY_BILLBOARD", 39],
            ["TYPE_PRIMARY_WARP_FX", 40],
            ["TYPE_PRIMARY_ATTACK_FX", 41],
            ["TYPE_PRIMARY_SIEGE_FX", 42],
            ["TYPE_PRIMARY_DOCKED_FX", 43],
            ["TYPE_MAX", 44]
        ])
    }),
    EveSOFDataHull: Object.freeze({
        BuildClass: sourceEnum([
            ["BUILDCLASS_SHIP", 0],
            ["BUILDCLASS_MOBILE", 1],
            ["BUILDCLASS_STATIONARY", 2],
            ["BUILDCLASS_SWARM", 3],
            ["BUILDCLASS_EXTENSION", 4],
            ["BUILDCLASS_COUNT", 5]
        ]),
        ImpactEffectType: sourceEnum([
            ["IMPACTEFFECT_NONE", 0],
            ["IMPACTEFFECT_ELLIPSOID", 1],
            ["IMPACTEFFECT_HULL", 2]
        ]),
        BuildFilter: sourceEnum([
            ["STANDALONE", 1],
            ["NON_INSTANCED_PLACEMENT", 2],
            ["INSTANCED_PLACEMENT", 4],
            ["DEFAULT_FILTER", 0xffffffff]
        ])
    }),
    EveSOFDataHullDecalSetItem: Object.freeze({
        Usage: sourceEnum([
            ["USAGE_STANDARD", 0],
            ["USAGE_KILLCOUNTER", 1],
            ["USAGE_HOLE", 2],
            ["USAGE_CYLINDRICAL", 3],
            ["USAGE_GLOWCYLINDRICAL", 4],
            ["USAGE_GLOWSTANDARD", 5],
            ["USAGE_LOGO", 6],
            ["USAGE_MAX", 7]
        ])
    }),
    EveSOFDataLogoSet: Object.freeze({
        LogoType: sourceEnum([
            ["TYPE_PRIMARY", 0],
            ["TYPE_SECONDARY", 1],
            ["TYPE_TERTIARY", 2],
            ["TYPE_MARKING_01", 3],
            ["TYPE_MARKING_02", 4],
            ["TYPE_MAX", 5]
        ])
    }),
    EveSOFDataPatternLayer: Object.freeze({
        ProjectionType: sourceEnum([
            ["PROJECTION_REPEAT", 0],
            ["PROJECTION_CLAMP", 1],
            ["PROJECTION_BORDER", 2]
        ]),
        MaterialSource: sourceEnum([
            ["SOURCE_MATERIAL1", 0],
            ["SOURCE_MATERIAL2", 1],
            ["SOURCE_MATERIAL3", 2],
            ["SOURCE_MATERIAL4", 3],
            ["SOURCE_PATTERN1", 4],
            ["SOURCE_PATTERN2", 5]
        ])
    }),
    EveSOFDataPatternLayerProperties: Object.freeze({
        ProjectionType: sourceEnum([
            ["PROJECTION_REPEAT", 0],
            ["PROJECTION_CLAMP", 1],
            ["PROJECTION_BORDER", 2]
        ])
    })
});

const SOURCE_MEMBER_LEAF_OVERRIDES = Object.freeze({
    "CcpMath::AxisAlignedBox": Object.freeze({
        m_min: Object.freeze({
            cppType: "Vector3",
            default: Object.freeze({ cpp: "Vector3( 0, 0, 0 )", json: null, kind: "expression" })
        }),
        m_max: Object.freeze({
            cppType: "Vector3",
            default: Object.freeze({ cpp: "Vector3( 0, 0, 0 )", json: null, kind: "expression" })
        })
    })
});

function canonicalDefault(kind)
{
    const value = TYPE_DEFAULT[kind];
    if (Array.isArray(value)) return value.slice();
    if (value && typeof value === "object") return { ...value };
    return value === undefined ? null : value;
}

// ---------------------------------------------------------------------------
// C++ default expression parsers (ported from convert.cjs:2315-2353)
// ---------------------------------------------------------------------------

function unwrapCppConstructorExpression(value)
{
    const trimmed = String(value).trim();
    const match = trimmed.match(/^[A-Za-z_:][A-Za-z0-9_:<>]*\s*\((.*)\)$/s);
    return match ? match[1].trim() : trimmed;
}

function isNumericLiteral(value)
{
    const trimmed = String(value).trim();
    return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)f?$/i.test(trimmed) || /^0x[0-9a-f]+$/i.test(trimmed);
}

function readNumericLiteral(value)
{
    const trimmed = String(value).trim();
    if (/^0x[0-9a-f]+$/i.test(trimmed)) return Number(trimmed);
    return Number(trimmed.replace(/f$/i, ""));
}

function splitTopLevelArgs(input)
{
    const parts = [];
    let depth = 0;
    let current = "";
    let quote = null;
    let escaped = false;
    for (const ch of String(input))
    {
        if (quote)
        {
            current += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'")
        {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === "(" || ch === "[" || ch === "{" || ch === "<") depth++;
        else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") depth = Math.max(0, depth - 1);

        if (ch === "," && depth === 0)
        {
            parts.push(current);
            current = "";
        }
        else
        {
            current += ch;
        }
    }
    if (current.trim() !== "") parts.push(current);
    return parts.map(part => part.trim()).filter(part => part.length);
}

// Parse a schema `default` object into { determinate, value } | { determinate:false, raw }.
function parseSchemaDefault(def, kind, context = {})
{
    if (!def)
    {
        return { determinate: true, value: canonicalDefault(kind), source: "canonical" };
    }
    if (def.kind === "number" || def.kind === "boolean" || def.kind === "string")
    {
        return { determinate: true, value: def.json, source: "schema" };
    }
    if (def.kind === "null")
    {
        return { determinate: true, value: null, source: "schema" };
    }
    if (def.kind === "expression")
    {
        const cpp = String(def.cpp ?? "").trim();
        if (Object.hasOwn(CPP_DEFAULT_VALUE_OVERRIDES, cpp))
        {
            return { determinate: true, value: CPP_DEFAULT_VALUE_OVERRIDES[cpp], source: "source-constant" };
        }
        const enumValue = resolveEnumDefault(
            cpp,
            context.enumType,
            context.className,
            context.schemaRoot,
            context.enumQualifiedName
        );
        if (enumValue)
        {
            return { determinate: true, value: enumValue.value, source: "source-enum" };
        }
        if (cpp === "true" || cpp === "false")
        {
            return { determinate: true, value: cpp === "true", source: "cpp-boolean" };
        }
        const factors = cpp.split("*").map(part => part.trim());
        if (factors.length > 1 && factors.every(isNumericLiteral))
        {
            return {
                determinate: true,
                value: factors.map(readNumericLiteral).reduce((value, factor) => value * factor, 1),
                source: "cpp-product"
            };
        }
        const unwrapped = unwrapCppConstructorExpression(cpp);
        const args = splitTopLevelArgs(unwrapped);
        if (args.length > 1 && args.every(isNumericLiteral))
        {
            return { determinate: true, value: args.map(readNumericLiteral), source: "cpp-array" };
        }
        if (args.length === 1 && isNumericLiteral(args[0]))
        {
            return { determinate: true, value: readNumericLiteral(args[0]), source: "cpp-number" };
        }
        // Fall back to the type's canonical default so enum/struct expressions still compare cleanly.
        return { determinate: true, value: canonicalDefault(kind), source: "canonical", note: `schema cpp default "${cpp}" not comparable` };
    }
    return { determinate: true, value: canonicalDefault(kind), source: "canonical" };
}

// ---------------------------------------------------------------------------
// C++ type spelling -> emitted @type.* kind
// ---------------------------------------------------------------------------

function normalizeCppType(cppType)
{
    return String(cppType || "")
        .replace(/\b(?:const|mutable)\b/g, "")
        .replace(/&/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeCppTypeName(cppType)
{
    const type = normalizeCppType(cppType).replace(/\s*\*+$/, "").trim();
    if (/^std::basic_string\s*</.test(type))
    {
        const characterType = splitTopLevelArgs(type.slice(type.indexOf("<") + 1, type.lastIndexOf(">")))[0];
        if (characterType === "wchar_t") return "std::wstring";
        if (characterType === "char") return "std::string";
    }
    return type;
}

function isRotationLike(name)
{
    return /(?:rotation|quat|quaternion)/i.test(String(name || ""));
}

// The source scanner can mistake getter bodies and initializer fragments for C++
// declarations (for example `return`, `min =`, or `value[0] =`). Keep those
// artifacts available in the raw schema, but never let them outrank a real field
// declaration when deriving the public Blue graph shape.
function isUsefulCppType(cppType)
{
    const value = String(cppType || "").trim();
    if (!value) return false;
    if (/^return(?:\s|$)/.test(value)) return false;
    if (/^(?:min|max)\s*=/.test(value)) return false;
    if (/\[[^\]]*\]\s*=/.test(value)) return false;
    return true;
}

function isColorLike(name)
{
    return /color/i.test(String(name || ""));
}

function isExpressionLike(name)
{
    return /expression/i.test(String(name || ""));
}

function isOpaqueNamedValueType(name)
{
    return /^[A-Z_][A-Za-z0-9_]*$/.test(String(name || ""));
}

function cleanNamedType(cppType)
{
    const type = String(cppType || "")
        .replace(/\b(?:const|mutable)\b/g, "")
        .replace(/[&*]/g, "")
        .replace(/^P(?=[A-Z])/, "")
        .replace(/Ptr$/, "")
        .replace(/Ref$/, "")
        .replace(/\s+/g, " ")
        .trim();
    const wrapper = type.match(/^(?:std::)?(?:unique_ptr|shared_ptr|weak_ptr)\s*<\s*(.+?)\s*>$/);
    return wrapper ? cleanNamedType(wrapper[1]) : type;
}

function collectionItemType(cppType)
{
    const raw = String(cppType || "");
    const template = raw.match(/<(.+)>/);
    if (template)
    {
        const args = splitTopLevelArgs(template[1].trim());
        return stripStructureSuffix(cleanNamedType(args.at(-1) || template[1].trim()));
    }
    const named = raw.match(/^P?(.+?)(?:Vector|List)$/);
    if (named) return stripStructureSuffix(cleanNamedType(named[1]));
    return null;
}

const ENUM_CATALOG_CACHE = new Map();

// Scanner-qualified aliases for namespace enums whose current report records
// retain the declared tail but omit the namespace. Keep this source-proven and
// narrow: an unrelated scoped Quality/Shape/Usage must not bind by short name.
const ENUM_CATALOG_QUALIFIED_ALIASES = Object.freeze({
    "PostProcess::Quality": "Quality",
    "Tr2Bokeh::Shape": "Shape",
    "cmf::Usage": "Usage"
});

const ENUM_CATALOG_CLASS_ALIASES = Object.freeze({
    "VertexElement::Usage": "Usage"
});

function enumCatalog(schemaRoot = DEFAULT_SCHEMA_ROOT)
{
    const root = path.resolve(schemaRoot || DEFAULT_SCHEMA_ROOT);
    const cached = ENUM_CATALOG_CACHE.get(root);
    if (cached) return cached;

    const enumPath = path.join(root, "enums.json");
    const data = fs.existsSync(enumPath) ? readJson(enumPath) : null;
    const entries = Array.isArray(data?.enums) ? data.enums : [];
    ENUM_CATALOG_CACHE.set(root, entries);
    return entries;
}

function knownEnumNames(schemaRoot = DEFAULT_SCHEMA_ROOT)
{
    const names = new Set(Object.keys(SOURCE_SHARED_ENUM_OVERRIDES));
    for (const entry of enumCatalog(schemaRoot))
    {
        const name = cleanNamedType(entry?.name);
        if (name) names.add(name);
    }
    return names;
}

function enumCatalogIdentity(entry)
{
    if (!entry?.name) return null;
    if (entry.qualifiedName) return String(entry.qualifiedName);
    if (entry.ownerClass) return `${entry.ownerClass}::${entry.name}`;
    return String(entry.name);
}

/**
 * The name the runtime registers an enum under: the Carbon library the declaring file belongs to, then the C++ qualified name with
 * dots ("trinity.TriDebugFont", "trinity.ImageIO.PixelFormat", "blue.TRIEXTRAPOLATION").
 *
 * @param {object} entry A catalog enum entry.
 * @returns {string|null} The registered name, or null when the entry has no source file.
 */
function enumRegisteredName(entry)
{
    const identity = enumCatalogIdentity(entry);
    const library = String(entry?.source || "").split("/")[0];
    return identity && library ? `${library}.${identity.split("::").join(".")}` : null;
}

/**
 * The registered name of the one library-level enum called `name`, for an enum the field's own type does not scope.
 *
 * @param {string} name The enum's short name.
 * @param {string} schemaRoot The schema root holding enums.json.
 * @returns {string|null} The registered name, or null when none or several enums match.
 */
function globalEnumRegisteredName(name, schemaRoot)
{
    if (!name) return null;
    const matches = enumCatalog(schemaRoot).filter(entry => entry?.name === name && !entry.ownerClass && !String(enumCatalogIdentity(entry)).includes("::"));
    return matches.length === 1 ? enumRegisteredName(matches[0]) : null;
}

function catalogEnumReference(enumType, cppType, className, schemaRoot = DEFAULT_SCHEMA_ROOT)
{
    const entries = enumCatalog(schemaRoot);
    const namedCpp = normalizeCppTypeName(cppType || "");
    const namedEnum = cleanNamedType(enumType || "");
    const qualified = [];
    if (namedEnum.includes("::")) qualified.push(namedEnum);
    if (namedCpp.includes("::")) qualified.push(namedCpp);

    for (const identity of qualified)
    {
        const matches = entries.filter(entry => enumCatalogIdentity(entry) === identity);
        if (matches.length === 1) return matches[0];

        const alias = ENUM_CATALOG_QUALIFIED_ALIASES[identity];
        if (alias)
        {
            const aliased = entries.filter(entry => enumCatalogIdentity(entry) === alias);
            if (aliased.length === 1) return aliased[0];
        }
    }

    const declaredName = cleanNamedType(namedEnum.split("::").at(-1) || namedCpp.split("::").at(-1));
    const classAlias = className && declaredName
        ? ENUM_CATALOG_CLASS_ALIASES[`${className}::${declaredName}`]
        : null;
    if (classAlias)
    {
        const aliased = entries.filter(entry => enumCatalogIdentity(entry) === classAlias);
        if (aliased.length === 1) return aliased[0];
    }
    if (className && declaredName)
    {
        const owned = entries.filter(entry =>
            entry?.ownerClass === className && entry.name === declaredName
        );
        if (owned.length === 1) return owned[0];
    }
    return null;
}

function enumReferenceFrom(enumType, cppType, className = null, schemaRoot = DEFAULT_SCHEMA_ROOT)
{
    const generic = /^(?:Type|Enum|Mode)$/;
    const named = normalizeCppTypeName(cppType || "");
    const scoped = named.match(/^(.+?)::([A-Za-z_]\w*)$/);
    const entry = catalogEnumReference(enumType, cppType, className, schemaRoot);
    if (entry)
    {
        const scope = scoped ? cleanNamedType(scoped[1]) : null;
        const projectionName = !entry.ownerClass && scope && generic.test(entry.name)
            ? scope
            : entry.name;
        return {
            enumType: projectionName,
            enumQualifiedName: enumCatalogIdentity(entry),
            enumRegisteredName: enumRegisteredName(entry),
            enumOwnerClass: entry.ownerClass || null
        };
    }

    const cleanEnumType = cleanNamedType(enumType || "");
    if (cleanEnumType && !generic.test(cleanEnumType))
    {
        return { enumType: cleanEnumType, enumQualifiedName: null, enumRegisteredName: globalEnumRegisteredName(cleanEnumType, schemaRoot), enumOwnerClass: null };
    }
    if (scoped)
    {
        const scope = cleanNamedType(scoped[1]);
        const tail = cleanNamedType(scoped[2]);
        return {
            enumType: scope.endsWith("Enum") || !generic.test(tail) ? tail : scope,
            enumQualifiedName: null,
            enumOwnerClass: null
        };
    }
    const fallback = cleanEnumType || (named ? cleanNamedType(named) : null);
    return { enumType: fallback, enumQualifiedName: null, enumOwnerClass: null };
}

function sourceOwnedEnums(className)
{
    return Object.entries(SOURCE_OWNED_ENUM_OVERRIDES[className] || {}).map(([name, values]) => ({
        name,
        qualifiedName: `${className}::${name}`,
        ownerClass: className,
        values
    }));
}

function ownedEnumsForClass(className, schemaRoot = DEFAULT_SCHEMA_ROOT)
{
    const byName = new Map();
    for (const entry of enumCatalog(schemaRoot))
    {
        if (entry?.ownerClass === className && entry.name && Array.isArray(entry.values))
        {
            byName.set(entry.name, entry);
        }
    }
    for (const entry of sourceOwnedEnums(className)) byName.set(entry.name, entry);
    return [...byName.values()];
}

function resolveEnumDefault(expression, enumType, className, schemaRoot = DEFAULT_SCHEMA_ROOT, enumQualifiedName = null)
{
    if (!enumType || !expression) return null;
    const parts = String(expression).trim().split("::");
    const memberName = parts.at(-1);
    if (!/^[A-Za-z_]\w*$/.test(memberName)) return null;

    if (enumQualifiedName)
    {
        const exact = enumCatalog(schemaRoot).filter(entry =>
            enumCatalogIdentity(entry) === enumQualifiedName && Array.isArray(entry.values)
        );
        if (exact.length === 1)
        {
            const member = exact[0].values.find(value => value.name === memberName);
            if (member) return member;
        }
    }

    const owned = ownedEnumsForClass(className, schemaRoot)
        .filter(entry => entry.name === enumType || entry.qualifiedName === enumType);
    for (const entry of owned)
    {
        const member = entry.values.find(value => value.name === memberName);
        if (member) return member;
    }

    const classShared = className && SOURCE_REFERENCED_ENUM_OVERRIDES[className]?.[enumType]
        ? sourceSharedEnum(enumType, className)
        : null;
    if (classShared)
    {
        const member = classShared.values.find(value => value.name === memberName);
        if (member) return member;
    }

    const matches = enumCatalog(schemaRoot).filter(entry =>
        (entry?.name === enumType || entry?.qualifiedName === enumType) &&
        Array.isArray(entry.values)
    );
    const resolved = matches
        .map(entry => entry.values.find(value => value.name === memberName))
        .filter(Boolean);
    if (resolved.length === 1) return resolved[0];
    if (resolved.length > 1 && resolved.every(value => value.value === resolved[0].value)) return resolved[0];
    const shared = sourceSharedEnum(enumType);
    if (shared)
    {
        const member = shared.values.find(value => value.name === memberName);
        if (member) return member;
    }
    return null;
}

// Source-proven typedef aliases where the alias name does not carry enough structure.
// Shader aliases come from trinity/trinity/Shader/Tr2EffectDescription.h;
// other owners are identified beside their entries.
const COLLECTION_TYPE_ALIASES = Object.freeze({
    // Tr2MaterialParameterStore.h stores the Blue interface dictionary.
    PITriEffectParameterDict: { kind: "map", arg: { kind: "rootRef", className: "ITriEffectParameter" } },
    Tr2EffectResourceMap: { kind: "map", arg: "Tr2EffectResource" },
    Tr2SamplerSetupMap: { kind: "map", arg: "Tr2SamplerSetup" },
    Tr2EffectParameterAnnotationMap: { kind: "list", arg: "Tr2EffectParameterAnnotation" },
    Tr2EffectAnnotationMap: { kind: "map", arg: "Tr2EffectParameterAnnotationMap" }
});

// Source-backed corrections for C++ structures whose public Blue wire shape and
// defaults are defined in a .cpp BlueStructureDefinition rather than as class
// attributes or member initializers visible to the schema scan.
const SOF_FACTION_COLOR_NAMES = Object.freeze([
    "Killmark",
    "PrimaryForcefield",
    "SecondaryForcefield",
    "PrimaryFx",
    "SecondaryFx",
    "PrimaryWarpFx",
    "PrimaryAttackFX",
    "PrimarySiegeFX",
    "PrimaryDockedFX",
    "Primary",
    "Secondary",
    "Tertiary",
    "Black",
    "White",
    "Yellow",
    "Orange",
    "Red",
    "Blue",
    "Green",
    "Cyan",
    "Fire",
    "PrimaryHologram",
    "SecondaryHologram",
    "TertiaryHologram",
    "PrimaryLight",
    "SecondaryLight",
    "TertiaryLight",
    "WhiteLight",
    "Hull",
    "Glass",
    "Reactor",
    "Darkhull",
    "Booster",
    "PrimaryBanner",
    "PrimaryBillboard",
    "PrimarySpotlight",
    "SecondarySpotlight",
    "TertiarySpotlight",
    "State0",
    "State1",
    "State2",
    "State3",
    "StateVulnerable",
    "StateInvulnerable"
]);

const SOF_FACTION_COLOR_SPECIAL_DEFAULTS = Object.freeze({
    PrimaryBillboard: Object.freeze([2.5, 2.5, 2.5, 2.5]),
    PrimaryWarpFx: Object.freeze([1, 99 / 255, 51 / 255, 1]),
    PrimaryAttackFX: Object.freeze([1, 24 / 255, 11 / 255, 1]),
    PrimarySiegeFX: Object.freeze([1, 94 / 255, 45 / 255, 1]),
    PrimaryDockedFX: Object.freeze([76 / 255, 130 / 255, 226 / 255, 1])
});

const SOF_FACTION_COLOR_FIELD_OVERRIDES = Object.freeze(Object.fromEntries(
    SOF_FACTION_COLOR_NAMES.map(name => [
        name,
        Object.freeze({
            default: SOF_FACTION_COLOR_SPECIAL_DEFAULTS[name] || Object.freeze([0, 0, 0, 1])
        })
    ])
));

// EveSwarm::BehaviorProperties is an inline C++ value record. The current Blue
// scan resolves EveSOFDataGenericSwarm's dotted leaves as the root struct and
// consequently mislabels them as integer enums. Carbon's constructor in
// Eve/SpaceObject/EveSwarm.h is authoritative for all 25 float defaults.
const EVE_SWARM_BEHAVIOR_DEFAULTS = Object.freeze({
    mass: 1,
    speedMultiplier: 1.1,
    speedMinimum: 10,
    agility: 2,
    maxDistance0: 500,
    maxDistance1: 125,
    timeMultiplier: 1,
    maxTime: 0.2,
    speed0: 700,
    speed1: 1000,
    weightCohesion: 0.1,
    weightSeparation: 0.1,
    separationDistance: 250,
    weightAlign: 50,
    weightWander: 0.33,
    wanderFluctuation: 0.05,
    wanderDistance: 100,
    wanderRadius: 80,
    weightAnchor: 0.5,
    anchorRadius0: 75,
    anchorRadius1: 250,
    weightDeceleration: 0.1,
    maxDeceleration: 200,
    weightFormation: 1,
    formationDistance: 50
});

const SOF_GENERIC_SWARM_EXPOSED_FIELDS = Object.freeze([
    "speedMultiplier",
    "speedMinimum",
    "maxDistance0",
    "maxDistance1",
    "maxTime",
    "speed0",
    "speed1",
    "weightFormation",
    "weightCohesion",
    "weightSeparation",
    "weightAlign",
    "weightWander",
    "weightAnchor",
    "anchorRadius0",
    "anchorRadius1",
    "weightDeceleration",
    "maxDeceleration",
    "separationDistance",
    "formationDistance",
    "wanderFluctuation",
    "wanderDistance",
    "wanderRadius"
]);

function swarmBehaviorFieldOverrides(names)
{
    return Object.freeze(Object.fromEntries(names.map(name => [
        name,
        Object.freeze({
            kind: "float32",
            enumType: null,
            default: EVE_SWARM_BEHAVIOR_DEFAULTS[name]
        })
    ])));
}

const EVE_SWARM_BEHAVIOR_FIELD_OVERRIDES = swarmBehaviorFieldOverrides(
    Object.keys(EVE_SWARM_BEHAVIOR_DEFAULTS)
);
const SOF_GENERIC_SWARM_FIELD_OVERRIDES = swarmBehaviorFieldOverrides(
    SOF_GENERIC_SWARM_EXPOSED_FIELDS
);

// Native members are not part of the generated runtime surface merely because
// the header scanner can see them. This allowlist records the small set that
// has been reviewed as required runtime state alongside a class's Blue fields.
const REVIEWED_NATIVE_FIELD_INCLUSIONS = Object.freeze({
    EveSpaceObjectDecal: Object.freeze([
        "m_parentData",
        "m_parentBoneMatrix",
        "m_invParentBoneMatrix"
    ])
});

const SOURCE_FIELD_OVERRIDES = Object.freeze({
    // Tr2CurveColor.h and its PARENTLOCK constructor initializers own four
    // embedded curves. IROOT hydration requires these destinations to exist.
    Tr2CurveColor: Object.freeze(Object.fromEntries(["r", "g", "b", "a"].map(name => [name,
        Object.freeze({ kind: "root", typeArg: "Tr2CurveScalar", factory: "Tr2CurveScalar" })
    ]))),
    CompressionOptions: Object.freeze({
        // nvtt::Quality_Production; Blue exposes the chooser key PRODUCTION.
        quality: Object.freeze({ kind: "int32", enumType: "Quality", default: 2 })
    }),
    EveSwarm: EVE_SWARM_BEHAVIOR_FIELD_OVERRIDES,
    // EveSphereVolume_Blue.cpp exposes the leaves of two CcpMath::Sphere
    // members. The scanner currently attributes the root struct type to each
    // dotted leaf and consequently misclassifies all three leaves as an enum.
    EveSphereVolume: Object.freeze({
        position: Object.freeze({ kind: "vec3", enumType: null, default: [0, 0, 0] }),
        radius: Object.freeze({ kind: "float32", enumType: null, default: 1 }),
        innerRadius: Object.freeze({ kind: "float32", enumType: null, default: 1 })
    }),
    // Dotted-member enum projection used the enclosing struct name; the leaf
    // member is PostProcessEnums::Priority (EveChildFogVolume::m_settings.priority
    // and EveChildLightingOverride::m_overrides.priority).
    EveChildFogVolume: Object.freeze({
        priority: Object.freeze({ enumType: "Priority" })
    }),
    EveChildLightingOverride: Object.freeze({
        priority: Object.freeze({ enumType: "Priority" })
    }),
    EveSOFDataBooster: Object.freeze({
        shape0: Object.freeze({ factory: "EveSOFDataBoosterShape" }),
        shape1: Object.freeze({ factory: "EveSOFDataBoosterShape" }),
        warpShape0: Object.freeze({ factory: "EveSOFDataBoosterShape" }),
        warpShape1: Object.freeze({ factory: "EveSOFDataBoosterShape" })
    }),
    EveSOFDataFactionColorSet: SOF_FACTION_COLOR_FIELD_OVERRIDES,
    EveSOFDataGeneric: Object.freeze({
        decalMinScreenSize: Object.freeze({ omit: true }),
        decalMinScreenSizeSTANDARD: Object.freeze({
            add: true,
            kind: "float32",
            member: "m_decalMinScreenSizes[EveSOFDataHullDecalSetItem::USAGE_STANDARD]",
            cppType: "float",
            flags: ["READWRITE", "PERSIST"],
            default: 0
        }),
        decalMinScreenSizeKILLCOUNTER: Object.freeze({
            add: true,
            kind: "float32",
            member: "m_decalMinScreenSizes[EveSOFDataHullDecalSetItem::USAGE_KILLCOUNTER]",
            cppType: "float",
            flags: ["READWRITE", "PERSIST"],
            default: 0
        }),
        decalMinScreenSizeHOLE: Object.freeze({
            add: true,
            kind: "float32",
            member: "m_decalMinScreenSizes[EveSOFDataHullDecalSetItem::USAGE_HOLE]",
            cppType: "float",
            flags: ["READWRITE", "PERSIST"],
            default: 0
        }),
        decalMinScreenSizeCYLINDRICAL: Object.freeze({
            add: true,
            kind: "float32",
            member: "m_decalMinScreenSizes[EveSOFDataHullDecalSetItem::USAGE_CYLINDRICAL]",
            cppType: "float",
            flags: ["READWRITE", "PERSIST"],
            default: 0
        }),
        decalMinScreenSizeGLOWCYLINDRICAL: Object.freeze({
            add: true,
            kind: "float32",
            member: "m_decalMinScreenSizes[EveSOFDataHullDecalSetItem::USAGE_GLOWCYLINDRICAL]",
            cppType: "float",
            flags: ["READWRITE", "PERSIST"],
            default: 0
        }),
        decalMinScreenSizeGLOWSTANDARD: Object.freeze({
            add: true,
            kind: "float32",
            member: "m_decalMinScreenSizes[EveSOFDataHullDecalSetItem::USAGE_GLOWSTANDARD]",
            cppType: "float",
            flags: ["READWRITE", "PERSIST"],
            default: 0
        }),
        decalMinScreenSizeLOGO: Object.freeze({
            add: true,
            kind: "float32",
            member: "m_decalMinScreenSizes[EveSOFDataHullDecalSetItem::USAGE_LOGO]",
            cppType: "float",
            flags: ["READWRITE", "PERSIST"],
            default: 0
        }),
        bannerShader: Object.freeze({
            kind: "root",
            typeArg: "EveSOFDataGenericShader",
            factory: "EveSOFDataGenericShader"
        })
    }),
    EveSOFDataGenericSwarm: SOF_GENERIC_SWARM_FIELD_OVERRIDES,
    EveSOFDataHullPlaneSetItem: Object.freeze({
        blinkMode: Object.freeze({ kind: "int32", enumType: "BlinkType" })
    }),
    EveSOFDataDecalIndexBuffer: Object.freeze({
        indexBuffer: Object.freeze({ kind: "typedArray", typeArg: "Uint32Array" })
    }),
    EveSOFDataHullDecalSet: Object.freeze({
        visibilityGroup: Object.freeze({ default: "primary" })
    }),
    EveSOFDataHullLightSet: Object.freeze({
        visibilityGroup: Object.freeze({ default: "primary" })
    }),
    EveSOFDataHullSpriteSet: Object.freeze({
        visibilityGroup: Object.freeze({ default: "primary" })
    }),
    EveSOFDataHullSpotlightSet: Object.freeze({
        visibilityGroup: Object.freeze({ default: "primary" })
    }),
    EveSOFDataHullSpotlightSetItem: Object.freeze({
        colorType: Object.freeze({ default: 12 })
    }),
    EveSOFDataHullPlaneSet: Object.freeze({
        visibilityGroup: Object.freeze({ default: "primary" })
    }),
    EveSOFDataHullExtensionPlacement: Object.freeze({
        distribution: Object.freeze({ factory: "EveSOFDataHullExtensionPlacementDistributionPlacement" }),
        descriptor: Object.freeze({ factory: "EveSOFDNADescriptor" })
    }),
    EveSOFDataHullExtensionPlacementDistributionParentMatch: Object.freeze({
        parentDescriptor: Object.freeze({ factory: "EveSOFDNADescriptor" })
    }),
    EveSOFDataHullLightSetItem: Object.freeze({
        lightColor: Object.freeze({ kind: "int32", enumType: "ColorType" }),
        flags: Object.freeze({ default: 1 }),
        boneIndex: Object.freeze({ default: -1 }),
        noiseFrequency: Object.freeze({ default: 1 }),
        noiseOctaves: Object.freeze({ default: 1 })
    }),
    EveSOFDataHullLightSetSpotLight: Object.freeze({
        flags: Object.freeze({ default: 1 }),
        boneIndex: Object.freeze({ default: -1 }),
        noiseFrequency: Object.freeze({ default: 1 }),
        noiseOctaves: Object.freeze({ default: 1 })
    }),
    EveSOFDataHullLightSetTexturedPointLight: Object.freeze({
        flags: Object.freeze({ default: 1 }),
        boneIndex: Object.freeze({ default: -1 }),
        noiseFrequency: Object.freeze({ default: 1 }),
        noiseOctaves: Object.freeze({ default: 1 })
    }),
    Tr2SamplerOverride: Object.freeze({
        addressU: Object.freeze({ kind: "int32", enumType: "TextureAddressMode", default: 1 }),
        addressV: Object.freeze({ kind: "int32", enumType: "TextureAddressMode", default: 1 }),
        addressW: Object.freeze({ kind: "int32", enumType: "TextureAddressMode", default: 1 }),
        filter: Object.freeze({ kind: "int32", enumType: "TextureFilter", default: 2 }),
        mipFilter: Object.freeze({ kind: "int32", enumType: "TextureFilter", default: 2 }),
        maxAnisotropy: Object.freeze({ default: 4 }),
        sampler: Object.freeze({ omit: true })
    }),
    // TriDevice_Blue.cpp maps the Tr2PresentParametersAL member leaf and names
    // the actual chooser. The scanner sees only the enclosing struct type.
    TriDevice: Object.freeze({
        presentationInterval: Object.freeze({
            kind: "int32",
            enumType: "PresentInterval",
            default: 0
        })
    }),
    EveSpaceObjectVSData: Object.freeze({
        customMaskMatrix: Object.freeze({ kind: "array", typeArg: "mat4", default: [IDENTITY_MAT4, IDENTITY_MAT4] }),
        customMaskData: Object.freeze({ kind: "array", typeArg: "vec4", default: [[0, 0, 0, 0], [0, 0, 0, 0]] }),
        boneOffsets: Object.freeze({ kind: "array", typeArg: "uint32", default: [0, 0, 0, 0] })
    }),
    EveSpaceObjectPSData: Object.freeze({
        shLightingCoefficients: Object.freeze({ kind: "array", typeArg: "vec4", default: Array.from({ length: 7 }, () => [0, 0, 0, 0]) }),
        customMaskMaterialIDs: Object.freeze({ kind: "array", typeArg: "vec4", default: [[0, 0, 0, 0], [0, 0, 0, 0]] }),
        customMaskTargets: Object.freeze({ kind: "array", typeArg: "vec4", default: [[0, 0, 0, 0], [0, 0, 0, 0]] })
    }),
    EveSpacePerObjectData: Object.freeze({
        customMaskMatrix: Object.freeze({ kind: "array", typeArg: "mat4", default: [IDENTITY_MAT4, IDENTITY_MAT4] }),
        customMaskData: Object.freeze({ kind: "array", typeArg: "vec4", default: [[0, 0, 0, 0], [0, 0, 0, 0]] }),
        customMaskMaterialIDs: Object.freeze({ kind: "array", typeArg: "vec4", default: [[0, 0, 0, 0], [0, 0, 0, 0]] }),
        customMaskTargets: Object.freeze({ kind: "array", typeArg: "vec4", default: [[0, 0, 0, 0], [0, 0, 0, 0]] }),
        boneOffsets: Object.freeze({ kind: "array", typeArg: "uint32", default: [0, 0, 0, 0] }),
        shLighting: Object.freeze({ kind: "array", typeArg: "vec4", default: Array.from({ length: 7 }, () => [0, 0, 0, 0]) })
    }),
    EveSpaceObjectDecal: Object.freeze({
        batchType: Object.freeze({ default: 1 })
    }),
    Tr2GpuSharedEmitter: Object.freeze({
        angle: Object.freeze({ kind: "float32", enumType: null }),
        innerAngle: Object.freeze({ kind: "float32", enumType: null }),
        radius: Object.freeze({ kind: "float32", enumType: null }),
        minSpeed: Object.freeze({ kind: "float32", enumType: null }),
        maxSpeed: Object.freeze({ kind: "float32", enumType: null }),
        minLifeTime: Object.freeze({ kind: "float32", enumType: null }),
        maxLifeTime: Object.freeze({ kind: "float32", enumType: null }),
        sizes: Object.freeze({ kind: "vec3", enumType: null, default: [0, 0, 0] }),
        sizeVariance: Object.freeze({ kind: "float32", enumType: null }),
        color0: Object.freeze({ kind: "color", enumType: null, default: [0, 0, 0, 0] }),
        color1: Object.freeze({ kind: "color", enumType: null, default: [0, 0, 0, 0] }),
        color2: Object.freeze({ kind: "color", enumType: null, default: [0, 0, 0, 0] }),
        color3: Object.freeze({ kind: "color", enumType: null, default: [0, 0, 0, 0] }),
        textureIndex: Object.freeze({ kind: "uint32", enumType: null }),
        colorMidpoint: Object.freeze({ kind: "float32", enumType: null, default: 0.5 }),
        velocityStretchRotation: Object.freeze({ kind: "float32", enumType: null }),
        drag: Object.freeze({ kind: "float32", enumType: null }),
        turbulenceAmplitude: Object.freeze({ kind: "float32", enumType: null }),
        turbulenceFrequency: Object.freeze({ kind: "uint32", enumType: null, default: 1 }),
        gravity: Object.freeze({ kind: "float32", enumType: null })
    }),
    Tr2GpuUniqueEmitter: Object.freeze({
        attractorStrength: Object.freeze({
            add: true,
            kind: "float32",
            enumType: null,
            default: 0,
            member: "m_params.attractorStrength",
            cppType: "float",
            flags: ["READWRITE", "PERSIST", "NOTIFY"]
        })
    }),
    Tr2MeshBase: Object.freeze({
        maxVertexScale: Object.freeze({ kind: "float32", enumType: null, default: 1 }),
        maxVertexDisplacement: Object.freeze({ kind: "float32", enumType: null, default: 0 }),
        rotatesVertices: Object.freeze({ kind: "boolean", enumType: null, default: false })
    }),
    TriRenderJob: Object.freeze({
        steps: Object.freeze({ kind: "list", typeArg: "TriRenderStep", enumType: null, default: [] })
    }),
    TriStepSetStdRndStates: Object.freeze({
        renderingMode: Object.freeze({ default: 1 })
    })
});

function applySourceFieldOverrides(className, fields)
{
    const overrides = SOURCE_FIELD_OVERRIDES[className];
    if (!overrides) return;
    for (let index = fields.length - 1; index >= 0; index--)
    {
        const field = fields[index];
        const override = overrides[field.name];
        if (!override) continue;
        if (override.omit)
        {
            fields.splice(index, 1);
            continue;
        }
        if (override.kind)
        {
            field.kind = override.kind;
            field.typeArg = override.typeArg || null;
        }
        if (Object.hasOwn(override, "enumType"))
        {
            field.enumType = override.enumType;
            field.enumQualifiedName = null;
            field.enumOwnerClass = null;
        }
        if (Object.hasOwn(override, "default"))
        {
            field.default = { determinate: true, value: override.default, source: "source-override" };
        }
        if (override.factory)
        {
            field.default = {
                determinate: true,
                value: { __factory: override.factory },
                source: "source-factory"
            };
        }
        field.notes.push("source-backed Blue structure override");
    }
    for (const [name, override] of Object.entries(overrides))
    {
        if (!override.add || fields.some(field => field.name === name)) continue;
        fields.push(buildExpectedField({
            name,
            member: override.member || name,
            cppType: override.cppType || null,
            flags: override.flags || [],
            kindInfo: {
                kind: override.kind,
                arg: override.typeArg || null,
                enumType: override.enumType || null,
                enumQualifiedName: null,
                enumOwnerClass: null
            },
            parsedDefault: {
                determinate: true,
                value: Object.hasOwn(override, "default") ? override.default : canonicalDefault(override.kind),
                source: "source-override"
            },
            notes: ["source-backed Blue structure override"]
        }));
    }
}

// Carbon wraps by-value list items in generated "<Item>Structure" holders
// (e.g. PTr2CurveScalarKeyStructureList). The runtime item class is the unwrapped name.
function stripStructureSuffix(name)
{
    if (!name) return name;
    return String(name).replace(/Structure$/, "");
}

// Carbon clock types (Be::Time, CcpTime) are int64 tick clocks in C++, converted via
// TimeAsDouble/TimeAsFloat to seconds before curve evaluation. Runtime-facing JS uses a
// numeric seconds scalar (float64), never a fake enum "Time" or a raw struct; raw ticks
// belong only in explicit binary or format readers.
const TIME_SCALAR_CPP = new Set(["Be::Time", "CcpTime"]);
function isTimeScalarCpp(cppType)
{
    return TIME_SCALAR_CPP.has(String(cppType || "").trim());
}

// Returns { kind, arg?, enumType? }
/**
 * Collapse a schema class identity into a legal JavaScript identifier.
 *
 * Class-scope structs are documented as `Owner.Inner`; the JavaScript class
 * concatenates the two (`OwnerInner`). Top-level identities pass through.
 *
 * @param {string} className Schema class identity.
 * @returns {string} A legal JavaScript class identifier.
 */
function toJsClassIdentity(className)
{
    return String(className || "").split(".").filter(Boolean).join("");
}

// Carbon math value types. JavaScript models these with the runtime global math
// containers, so they never resolve to a class reference - not even behind a
// pointer (see the pointer guard in inferKindFromCpp).
const MATH_VALUE_CPP_TYPES = new Set([
    "Vector2", "Vector3", "Vector4",
    "Color", "ColorRGBA", "LinearColor",
    "Quaternion",
    "Matrix3", "Mat3",
    "Matrix", "Matrix4", "Mat4", "TriMatrix"
]);

function inferKindFromCpp(cppType, name, schemaRoot = DEFAULT_SCHEMA_ROOT, className = null)
{
    const original = String(cppType || "").trim();
    const type = normalizeCppType(original);
    const named = normalizeCppTypeName(original);

    if (!type) return { kind: "unknown" };
    if (isTimeScalarCpp(original)) return { kind: "float64" };
    // BlueTypeTraits.h maps BlueWeakRef<T> to IROOTWEAKREF, not IROOTPTR.
    const weakRef = type.match(/^(?:BlueWeakRef|std::weak_ptr)\s*<\s*(.+)\s*>$/);
    if (weakRef) return { kind: "rootWeak", arg: cleanNamedType(weakRef[1]) };
    // Tr2Effect.h declares this alias locally; do not guess a global
    // EffectResource class from the alias spelling.
    if (className === "Tr2Effect" && named === "EffectResourceList")
    {
        return { kind: "list", arg: { kind: "rootRef", className: "ITriEffectResourceParameter" } };
    }
    if (COLLECTION_TYPE_ALIASES[named]) return { ...COLLECTION_TYPE_ALIASES[named] };
    if (type.includes("std::vector") || /(?:Vector|List)$/.test(named)) return { kind: "list", arg: collectionItemType(original) };
    if (type.includes("std::map") || /Map$/.test(named)) return { kind: "map", arg: collectionItemType(original) };
    if (type.includes("std::set") || /Set$/.test(named)) return { kind: "set", arg: collectionItemType(original) };
    // A pointer to a math VALUE type is still that value (Carbon passes
    // `const Vector4*` to hand over an array of them, e.g. the packed
    // spherical-harmonic coefficients). There is no Vector4 class to reference -
    // JavaScript uses the runtime global math containers - so these must resolve
    // to their math kind rather than to a dangling rootRef.
    if (!MATH_VALUE_CPP_TYPES.has(named)
        && (/\*$/.test(type) || /^P(?:I)?[A-Z]\w+$/.test(named) || /(?:Ptr|Ref)$/.test(named)))
    {
        // A raw `T*` member does not own what it points at; BluePtr, PT and XPtr typedefs do.
        return { kind: /\*$/.test(type) ? "rootWeak" : "rootRef", arg: cleanNamedType(original) };
    }

    switch (named)
    {
        case "bool": return { kind: "boolean" };
        case "char": case "int8_t": return { kind: "int8" };
        case "uint8_t": case "byte": case "unsigned char": return { kind: "uint8" };
        case "int16_t": case "short": return { kind: "int16" };
        case "uint16_t": case "ushort": case "unsigned short": return { kind: "uint16" };
        case "int": case "int32_t": case "long": return { kind: "int32" };
        case "uint": case "uint32_t": case "ulong": case "unsigned": case "unsigned int": case "unsigned long": return { kind: "uint32" };
        case "int64_t": case "longlong": return { kind: "int64" };
        case "uint64_t": case "size_t": case "ulonglong": return { kind: "uint64" };
        case "float": return { kind: "float32" };
        case "double": return { kind: "float64" };
        case "std::string": case "BlueSharedString":
            return { kind: isResourcePathMember(className, name) ? "path" : isExpressionLike(name) ? "expression" : "string" };
        case "std::wstring": case "BlueSharedStringW":
            return { kind: isResourcePathMember(className, name) ? "wpath" : "wstring" };
        case "Vector2": return { kind: "vec2" };
        case "Vector3": return { kind: "vec3" };
        case "Vector4": return { kind: isRotationLike(name) ? "quat" : isColorLike(name) ? "color" : "vec4" };
        case "Color": case "ColorRGBA": case "LinearColor": return { kind: "color" };
        case "Quaternion": return { kind: "quat" };
        case "Matrix3": case "Mat3": return { kind: "mat3" };
        case "Matrix": case "Matrix4": case "Mat4": case "TriMatrix": return { kind: "mat4" };
        default: break;
    }

    const scoped = named.match(/^(.+?)::([A-Za-z_]\w*)$/);
    const enumLikeTail = /(?:Type|Usage|Mode|Enum)$/;
    if (scoped && (
        scoped[1].endsWith("Enum") ||
        enumLikeTail.test(scoped[2]) ||
        knownEnumNames(schemaRoot).has(cleanNamedType(scoped[2]))
    ))
    {
        return { kind: "int32", ...enumReferenceFrom(null, named, className, schemaRoot) };
    }
    if (type.includes("::")) return { kind: "rawStruct", arg: cleanNamedType(original) };
    if (knownEnumNames(schemaRoot).has(named))
    {
        return { kind: "int32", ...enumReferenceFrom(named, named, className, schemaRoot) };
    }
    if (isOpaqueNamedValueType(named)) return { kind: "rawStruct", arg: cleanNamedType(original) };
    return { kind: "unknown" };
}

const MATH_KINDS = new Set(["vec2", "vec3", "vec4", "color", "quat", "mat3", "mat4"]);
const INLINE_CPP_KINDS = new Set(
    [...KNOWN_TYPE_KINDS].filter(kind => !["unknown", "rawStruct", "root", "structList"].includes(kind))
);

// Resolve a usable enum name. Carbon inner enums are declared as `enum Type` (or Mode/…)
// inside a named scope, so an unscoped generic name resolves to the scope from the cppType
// (e.g. enumType "Type" + cppType "Tr2CurveExtrapolation::Type" -> "Tr2CurveExtrapolation").
// Map schema wire metadata (black entry) -> { kind, arg?, enumType? }.
function inferKindFromBlack(black, cppType, name, schemaRoot = DEFAULT_SCHEMA_ROOT, className = null)
{
    if (!black) return inferKindFromCpp(cppType, name, schemaRoot, className);

    const effectiveCppType = isUsefulCppType(black.cppType) ? black.cppType : cppType;

    // Be::Time/CcpTime wired as enum "Time" (or LONG) is still a numeric seconds scalar.
    if (isTimeScalarCpp(effectiveCppType)) return { kind: "float64" };
    if (black.beType === "IROOTWEAKREF")
    {
        const resolved = inferKindFromCpp(effectiveCppType, name, schemaRoot, className);
        return { kind: "rootWeak", arg: resolved.arg || cleanNamedType(effectiveCppType) };
    }

    if (black.wireType === "enum" || black.enumType)
    {
        return {
            kind: "int32",
            ...enumReferenceFrom(black.enumType, effectiveCppType, className, schemaRoot)
        };
    }

    switch (black.wireType)
    {
        case "stringRef":
            return { kind: isResourcePathMember(className, name) ? "path" : isExpressionLike(name) ? "expression" : "string" };
        case "wstringRef":
            return { kind: isResourcePathMember(className, name) ? "wpath" : "wstring" };
        case "bool": return { kind: "boolean" };
        case "float32": return { kind: "float32" };
        case "int32": return { kind: "int32" };
        case "uint32": return { kind: "uint32" };
        case "uint8": return { kind: "uint8" };
        case "uint16": return { kind: "uint16" };
        case "int64": return { kind: "int64" };
        case "floatArray":
        {
            const length = Number(black.length) || 0;
            if (length === 2) return { kind: "vec2" };
            if (length === 3) return { kind: "vec3" };
            if (length === 9) return { kind: "mat3" };
            if (length === 16) return { kind: "mat4" };
            const named = normalizeCppTypeName(effectiveCppType);
            if (named === "Quaternion" || isRotationLike(name)) return { kind: "quat" };
            if (named === "Color" || named === "ColorRGBA" || named === "LinearColor") return { kind: "color" };
            if (isColorLike(name)) return { kind: "color" };
            return { kind: "vec4" };
        }
        case "objectRef":
            return { kind: /\*\s*$/.test(normalizeCppType(effectiveCppType)) ? "rootWeak" : "rootRef", arg: cleanNamedType(effectiveCppType) };
        case "container":
        {
            const resolved = inferKindFromCpp(effectiveCppType, name, schemaRoot, className);
            const resolvedCollection = ["list", "map", "set", "array"].includes(resolved.kind);
            const kind = black.container === "dict" ? "map"
                : black.container === "array" ? "array"
                : resolvedCollection ? resolved.kind : "list";
            // A reviewed native layout makes this a BlueStructureList of its record
            // class. The layout is kept for review; the runtime reads it from the
            // record class's meta.struct, never from the list declaration.
            if (black.structure && ["list", "array"].includes(kind))
            {
                return { kind: "structList", arg: black.structure.name, structure: black.structure };
            }
            return { kind, arg: (resolvedCollection ? resolved.arg : null) || collectionItemType(effectiveCppType) };
        }
        // Carbon's BINARYBLOCK: @type.binary, beside the value type it holds.
        case "binaryBlock":
            return { kind: "typedArray", arg: "Uint8Array", binary: true };
        case "inlineObject":
        case "struct":
        {
            // Math value types (Quaternion, Color, Vector2/3/4, matrices) are wired as
            // inline objects in some docs but map to their @type.* math kinds, not struct.
            const resolved = inferKindFromCpp(effectiveCppType, name, schemaRoot, className);
            if (INLINE_CPP_KINDS.has(resolved.kind)
                && !["rootRef", "rootWeak"].includes(resolved.kind)) return resolved;
            return { kind: "root", arg: cleanNamedType(effectiveCppType) };
        }
        default:
            return inferKindFromCpp(effectiveCppType, name, schemaRoot, className);
    }
}

// ---------------------------------------------------------------------------
// Schema doc loading + expected-field derivation
// ---------------------------------------------------------------------------

function readJson(file)
{
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

function roleKey(names, role)
{
    if (!names || typeof names !== "object") return null;
    for (const [name, roles] of Object.entries(names))
    {
        const roleList = Array.isArray(roles) ? roles : String(roles).split(/\s+/);
        if (roleList.includes(role)) return name;
    }
    return null;
}

function stripMemberPrefix(member)
{
    if (!member) return null;
    const rootName = String(member).match(/[A-Za-z_][A-Za-z0-9_]*/);
    if (!rootName) return null;
    return rootName[0].replace(/^m_/, "");
}

function normalizeMemberPath(member)
{
    return String(member || "")
        .replace(/\s+/g, "")
        .replace(/\[[^\]]+\]/g, "");
}

function memberLeafName(member)
{
    const path = normalizeMemberPath(member);
    const leaf = path.split(".").at(-1) || null;
    return leaf ? leaf.replace(/^m_/, "") : null;
}

/**
 * Locate + read a schema doc. Options:
 *   { schema, schemaRoot, family, className }
 * Returns { doc, schemaPath, schemaRoot, family }.
 */
export function loadSchemaDoc(options = {})
{
    const schemaRoot = options.schemaRoot ? path.resolve(options.schemaRoot) : DEFAULT_SCHEMA_ROOT;

    if (options.schema)
    {
        const schemaPath = path.resolve(options.schema);
        if (!fs.existsSync(schemaPath))
        {
            throw withCode(new Error(`Schema doc not found: ${schemaPath}`), "schema-doc-missing");
        }
        const doc = readJson(schemaPath);
        // Root for member-path resolution is the parent of the family directory.
        const resolvedRoot = options.schemaRoot ? schemaRoot : path.resolve(path.dirname(schemaPath), "..");
        return { doc, schemaPath, schemaRoot: resolvedRoot, family: doc.family || options.family || null };
    }

    const className = options.className;
    if (!className)
    {
        throw withCode(new Error("Cannot locate schema doc without a class name or --schema path."), "schema-doc-missing");
    }

    if (options.family)
    {
        const familyIndexPath = path.join(schemaRoot, options.family, "index.json");
        if (!fs.existsSync(familyIndexPath))
        {
            throw withCode(new Error(`Unknown schema family "${options.family}" (no ${familyIndexPath}).`), "schema-doc-missing");
        }
        const familyIndex = readJson(familyIndexPath);
        const entry = (familyIndex.classes || []).find(item => item.blueClass === className || item.cppClass === className);
        if (!entry)
        {
            throw withCode(new Error(`Class "${className}" not found in family "${options.family}".`), "schema-doc-missing");
        }
        const schemaPath = path.join(schemaRoot, options.family, entry.jsonFile);
        return { doc: readJson(schemaPath), schemaPath, schemaRoot, family: options.family };
    }

    // Family-agnostic scan across the whole tree.
    const rootIndexPath = path.join(schemaRoot, "index.json");
    if (!fs.existsSync(rootIndexPath))
    {
        throw withCode(new Error(`Schema root index not found: ${rootIndexPath}`), "schema-doc-missing");
    }
    const rootIndex = readJson(rootIndexPath);
    const matches = [];
    for (const family of rootIndex.families || [])
    {
        const familyIndexPath = path.join(schemaRoot, family.index);
        if (!fs.existsSync(familyIndexPath)) continue;
        const familyIndex = readJson(familyIndexPath);
        for (const item of familyIndex.classes || [])
        {
            if (item.blueClass === className || item.cppClass === className)
            {
                matches.push({ family: family.name, jsonFile: path.join(schemaRoot, family.name, item.jsonFile) });
            }
        }
    }

    if (matches.length === 0)
    {
        throw withCode(new Error(`No schema doc found for class "${className}" under ${schemaRoot}.`), "schema-doc-missing");
    }
    if (matches.length > 1)
    {
        const families = matches.map(match => match.family).join(", ");
        throw withCode(new Error(`Class "${className}" is ambiguous across families [${families}]. Pass --family.`), "schema-doc-ambiguous");
    }

    return { doc: readJson(matches[0].jsonFile), schemaPath: matches[0].jsonFile, schemaRoot, family: matches[0].family };
}

function withCode(error, code)
{
    error.code = code;
    return error;
}

function isInterfaceLikeClassName(name)
{
    return /^I[A-Z]/.test(String(name || ""));
}

function hasClassBodyDetail(doc)
{
    return Boolean(
        doc?.blue?.isExposed ||
        (Array.isArray(doc?.attributes) && doc.attributes.length) ||
        (Array.isArray(doc?.black?.fields) && doc.black.fields.length) ||
        (Array.isArray(doc?.fields) && doc.fields.length) ||
        (Array.isArray(doc?.methods) && doc.methods.length)
    );
}

function parentHasEmittedClassBody(parent, schemaRoot, family)
{
    if (!parent?.jsonFile || !schemaRoot || !family)
    {
        return true;
    }
    const parentPath = path.join(schemaRoot, family, parent.jsonFile);
    if (!fs.existsSync(parentPath))
    {
        return false;
    }
    try
    {
        return hasClassBodyDetail(readJson(parentPath));
    }
    catch
    {
        return false;
    }
}

// Returns the concrete Carbon parent-class fact, if any. This is source/schema
// metadata for downstream libraries to consume; it is not a runtime policy
// default and does not imply that emitted classes must extend it.

/**
 * Resolves the emitted JavaScript base class for a scanned Carbon document and
 * family.
 */
export function schemaBaseClassForDoc(doc, options = {})
{
    const className = doc?.blueClass || doc?.cppClass || doc?.black?.className || null;
    const schemaRoot = options.schemaRoot ? path.resolve(options.schemaRoot) : null;
    const family = options.family || doc?.family || null;
    for (const parent of Array.isArray(doc?.parents) ? doc.parents : [])
    {
        const parentClass = parent?.cppClass;
        if (
            parentClass &&
            parentClass !== className &&
            parent.jsonFile &&
            !parent.external &&
            !isInterfaceLikeClassName(parentClass) &&
            parentHasEmittedClassBody(parent, schemaRoot, family)
        )
        {
            return parentClass;
        }
    }
    return null;
}

// Be::EDITFLAGS (blueexposure/include/BlueTypes.h): the access and
// serialization flags a field's `@edit` decorators must reproduce exactly.
// Each flag stands alone; PERSIST does not imply READ or WRITE. The editor
// flags FLAGS and ENUM are not compared here.
const EDIT_FLAG_ORDER = [ "READ", "WRITE", "NOTIFY", "HIDDEN", "PERSIST", "RPERSIST" ];
const EDIT_FLAG_ALIASES = { READWRITE: [ "READ", "WRITE" ], PERSISTONLY: [ "HIDDEN", "PERSIST" ] };

// The flags each edit-flag name sets: `@meta.<name>`, `be.<FLAG>` rows and the legacy `@blue.<name>`.
const EDIT_DECORATOR_FLAGS = {
    none: [],
    read: [ "READ" ],
    write: [ "WRITE" ],
    readwrite: [ "READ", "WRITE" ],
    notify: [ "NOTIFY" ],
    hidden: [ "HIDDEN" ],
    persist: [ "PERSIST" ],
    rpersist: [ "RPERSIST" ],
    persistOnly: [ "HIDDEN", "PERSIST" ]
};

/** Expands Carbon's flag names to the exact compared set, in canonical order. */
function expectedEditFlags(flags)
{
    const set = new Set();
    for (const flag of flags || [])
    {
        const name = String(flag).toUpperCase();
        for (const expanded of EDIT_FLAG_ALIASES[name] || [ name ]) set.add(expanded);
    }
    return EDIT_FLAG_ORDER.filter(flag => set.has(flag));
}

/** The flags a field's parsed `@edit` decorators set together. */
function actualEditFlags(decoratorNames)
{
    const set = new Set();
    for (const name of decoratorNames || [])
    {
        for (const flag of EDIT_DECORATOR_FLAGS[name] || []) set.add(flag);
    }
    return EDIT_FLAG_ORDER.filter(flag => set.has(flag));
}

/**
 * The `@edit` decorators that reproduce a flag set: `readwrite` for READ and
 * WRITE together, `persistOnly` for HIDDEN and PERSIST together, otherwise one
 * decorator per flag. `notify` is listed separately by the caller.
 */
function editDecoratorsFor(editFlags)
{
    const set = new Set(editFlags);
    const names = [];
    if (set.has("READ") && set.has("WRITE")) names.push("readwrite");
    else if (set.has("READ")) names.push("read");
    else if (set.has("WRITE")) names.push("write");
    if (set.has("HIDDEN") && set.has("PERSIST")) names.push("persistOnly");
    else
    {
        if (set.has("HIDDEN")) names.push("hidden");
        if (set.has("PERSIST")) names.push("persist");
    }
    if (set.has("RPERSIST")) names.push("rpersist");
    return names;
}

function expectedIo(flags)
{
    const editFlags = expectedEditFlags(flags);
    const decorators = editDecoratorsFor(editFlags);
    return {
        editFlags,
        decorators,
        ioName: decorators.length ? decorators.join("+") : null,
        notify: editFlags.includes("NOTIFY")
    };
}

function unionFlags(...lists)
{
    const seen = new Set();
    const result = [];
    for (const list of lists)
    {
        for (const flag of list || [])
        {
            if (!seen.has(flag))
            {
                seen.add(flag);
                result.push(flag);
            }
        }
    }
    return result;
}

// Resolve a dotted member (e.g. m_lightData.position) to a concrete leaf type via
// embedded nested field records first, then the root struct's own schema doc.
// Returns { cppType, default } | null.
function resolveMemberLeaf(doc, black, member, family, schemaRoot, declaredOn = null)
{
    if (!member || !member.includes(".")) return null;
    const leafMember = normalizeMemberPath(member).split(".").at(-1);
    const leafName = memberLeafName(member);
    const current = resolveMemberLeafInDoc(doc, member);
    if (current.field) return toResolvedMemberLeaf(current.field);

    const ownerDoc = declaredOn && declaredOn !== doc?.cppClass
        ? readFamilySchemaDoc(schemaRoot, family, declaredOn)
        : null;
    const ownerIsValueType = Boolean(
        ownerDoc &&
        ownerDoc.blue?.isExposed === false &&
        (!Array.isArray(ownerDoc.bases) || ownerDoc.bases.length === 0)
    );
    const owner = ownerDoc
        ? resolveMemberLeafInDoc(ownerDoc, member, ownerIsValueType)
        : { field: null, rootType: null };
    if (owner.field) return toResolvedMemberLeaf(owner.field);

    const rootTypes = [...new Set([current.rootType, owner.rootType, black?.cppType]
        .map(cleanNamedType)
        .filter(Boolean))];

    for (const rootType of rootTypes)
    {
        const sourceLeaf = SOURCE_MEMBER_LEAF_OVERRIDES[rootType]?.[leafMember];
        if (sourceLeaf) return sourceLeaf;
    }

    if (!family) return null;
    for (const rootType of rootTypes)
    {
        const rootDoc = readFamilySchemaDoc(schemaRoot, family, rootType);
        const leaf = (rootDoc?.fields || []).find(field =>
            isUsefulCppType(field.cppType) && memberLeafName(field.cppName) === leafName
        );
        if (leaf) return toResolvedMemberLeaf(leaf);
    }
    return null;
}

function resolveMemberLeafInDoc(doc, member, allowDirectLeaf = false)
{
    const fields = Array.isArray(doc?.fields) ? doc.fields : [];
    const memberPath = normalizeMemberPath(member);
    const memberRoot = memberPath.split(".")[0];
    const leafName = memberLeafName(memberPath);
    const exact = fields.find(field =>
        isUsefulCppType(field.cppType) && normalizeMemberPath(field.cppName) === memberPath
    );
    if (exact) return { field: exact, rootType: null };

    const rootField = topLevelFieldFor(doc, memberRoot);
    const rootType = isUsefulCppType(rootField?.cppType) ? cleanNamedType(rootField.cppType) : null;
    if (rootType)
    {
        const structured = fields.find(field =>
        {
            if (!isUsefulCppType(field.cppType)) return false;
            if (memberLeafName(field.cppName) !== leafName) return false;
            if (normalizeMemberPath(field.parent) === memberRoot) return true;
            return Boolean(field.nested && rootType && cleanNamedType(field.struct) === rootType);
        });
        return { field: structured || null, rootType: rootType || null };
    }

    // Some non-exposed, base-less schema docs represent the nested value type
    // directly (for example LightData), so there is no owner member root.
    const direct = allowDirectLeaf
        ? fields.find(field =>
            isUsefulCppType(field.cppType) && normalizeMemberPath(field.cppName) === leafName
        )
        : null;
    return { field: direct || null, rootType: null };
}

const SCHEMA_FAMILY_DIR_CACHE = new Map();

function listSchemaFamilyDirs(schemaRoot)
{
    if (SCHEMA_FAMILY_DIR_CACHE.has(schemaRoot)) return SCHEMA_FAMILY_DIR_CACHE.get(schemaRoot);
    let names = [];
    try
    {
        names = fs.readdirSync(schemaRoot, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name)
            .sort();
    }
    catch
    {
        names = [];
    }
    SCHEMA_FAMILY_DIR_CACHE.set(schemaRoot, names);
    return names;
}

function readFamilySchemaDoc(schemaRoot, family, typeName)
{
    if (!schemaRoot || !family || !typeName) return null;
    // Class-scope structs are written as dot-qualified docs (Owner.Inner), so
    // a scoped C++ reference (Owner::Inner) tries that exact doc before the
    // legacy unqualified fallbacks.
    const candidates = [
        cleanNamedType(typeName).replaceAll("::", "."),
        cleanNamedType(typeName),
        cleanNamedType(typeName).split("::").at(-1)
    ];
    // Embedded-struct types may be declared in another family (the eve smart
    // lights reach into lights/LightData), so fall back to the sibling family
    // dirs, own family first, in deterministic sorted order.
    const families = [family, ...listSchemaFamilyDirs(schemaRoot).filter(name => name !== family)];
    for (const familyName of families)
    {
        for (const candidate of new Set(candidates))
        {
            const file = path.join(schemaRoot, familyName, `${candidate}.json`);
            if (!fs.existsSync(file)) continue;
            try { return readJson(file); }
            catch { return null; }
        }
    }
    return null;
}

function ownerExposesBlueField(schemaRoot, family, ownerName, fieldName, role = "member")
{
    const ownerDoc = readFamilySchemaDoc(schemaRoot, family, ownerName);
    if (!ownerDoc) return true;

    const entries = role === "property" ? ownerDoc.properties : ownerDoc.attributes;
    return (Array.isArray(entries) ? entries : []).some(item =>
        (item.blueName || roleKey(item.black?.names, "name") || item.name || null) === fieldName
    );
}

const subclassExposureCache = new Map();

/**
 * Every attribute a class declares on a base that does not expose it, keyed by
 * base class then member path, with the subclasses that expose it and how.
 * Carbon exposes a field only on concrete classes, so a base such as Tr2Light
 * learns its flags from Tr2PointLight, Tr2SpotLight and the rest.
 */
function subclassExposures(schemaRoot)
{
    let byOwner = subclassExposureCache.get(schemaRoot);
    if (byOwner) return byOwner;

    byOwner = new Map();
    subclassExposureCache.set(schemaRoot, byOwner);
    if (!fs.existsSync(schemaRoot)) return byOwner;

    for (const entry of fs.readdirSync(schemaRoot, { withFileTypes: true }))
    {
        if (!entry.isDirectory()) continue;
        const directory = path.join(schemaRoot, entry.name);
        for (const file of fs.readdirSync(directory))
        {
            if (!file.endsWith(".json")) continue;
            let doc = null;
            try { doc = readJson(path.join(directory, file)); }
            catch { continue; }
            const exposer = doc.cppClass || doc.blueClass || null;
            for (const attr of Array.isArray(doc.attributes) ? doc.attributes : [])
            {
                const owner = attr.declaredOn || attr.black?.declaredOn || null;
                if (!owner || owner === exposer || !attr.member) continue;
                // An embedded owner (m_destination.m_path, declared on
                // Tr2BindingPoint) is keyed by its leaf; its Blue name belongs
                // to the embedding class, so it is not carried over.
                const memberPath = normalizeMemberPath(attr.member);
                const embedded = memberPath.includes(".");
                const member = embedded ? `m_${memberLeafName(memberPath)}` : memberPath;
                if (!byOwner.has(owner)) byOwner.set(owner, new Map());
                const members = byOwner.get(owner);
                if (!members.has(member)) members.set(member, []);
                members.get(member).push({
                    exposer,
                    blueName: embedded ? null : attr.blueName || null,
                    flags: Array.isArray(attr.flags) ? attr.flags : []
                });
            }
        }
    }
    return byOwner;
}

/**
 * The flags a base-class member takes from the subclasses that expose it.
 * Returns null when no subclass exposes it, { flags, blueName } when every
 * subclass agrees, and { conflict } when they disagree: the checker then
 * reports the disagreement rather than picking one.
 */
function subclassExposureFor(schemaRoot, ownerName, member)
{
    const exposures = subclassExposures(schemaRoot).get(ownerName)?.get(normalizeMemberPath(member));
    if (!exposures?.length) return null;

    const flagKey = item => expectedEditFlags(item.flags).join("|");
    const flagSets = new Set(exposures.map(flagKey));
    if (flagSets.size > 1)
    {
        const byFlags = new Map();
        for (const item of exposures)
        {
            const key = flagKey(item);
            if (!byFlags.has(key)) byFlags.set(key, []);
            byFlags.get(key).push(item.exposer);
        }
        return { conflict: [ ...byFlags ].map(([ key, exposers ]) => ({ editFlags: key ? key.split("|") : [], exposers })) };
    }

    const blueNames = new Set(exposures.map(item => item.blueName));
    return {
        flags: exposures[0].flags,
        blueName: blueNames.size === 1 ? [ ...blueNames ][0] : null
    };
}

function ownerExposesBlueMethod(schemaRoot, family, ownerName, methodName)
{
    const ownerDoc = readFamilySchemaDoc(schemaRoot, family, ownerName);
    if (!ownerDoc) return true;
    return (Array.isArray(ownerDoc.methods) ? ownerDoc.methods : [])
        .some(item => (item.blueName || item.target || null) === methodName);
}

function toResolvedMemberLeaf(field)
{
    return {
        cppType: field.cppType,
        default: field.default || null
    };
}

function topLevelFieldFor(doc, member)
{
    if (!member) return null;
    const memberPath = normalizeMemberPath(member);
    const root = memberPath.split(".")[0];
    const matches = (doc.fields || []).filter(item =>
    {
        const fieldPath = normalizeMemberPath(item.cppName);
        return fieldPath === root || fieldPath === memberPath;
    });
    return matches.find(item => isUsefulCppType(item.cppType)) || matches[0] || null;
}

function topLevelDefaultFor(doc, member)
{
    return topLevelFieldFor(doc, member)?.default || null;
}

const INLINE_WIRE_TYPES = new Set(["inlineObject", "struct"]);

/**
 * Derive the expected field and method set from a schema doc.
 * Returns { fields, methods, fallback, meta } where meta = { className, family, shapeHash, isExposed }.
 * fallback is null unless the doc carries no field/method detail (interface / no-detail class).
 */
export function deriveExpectedFields(doc, options = {})
{
    const schemaRoot = options.schemaRoot ? path.resolve(options.schemaRoot) : DEFAULT_SCHEMA_ROOT;
    const family = options.family || doc.family || null;
    const includeInherited = Boolean(options.includeInherited);
    const className = doc.blueClass || doc.cppClass || doc.black?.className || null;
    const shapeHash = doc.hashes?.shapeHash || null;
    const isExposed = Boolean(doc.blue?.isExposed);

    const meta = {
        className,
        family,
        shapeHash,
        isExposed,
        cppClass: doc.cppClass || className,
        sourceBaseClass: schemaBaseClassForDoc(doc, { schemaRoot, family })
    };

    const attributes = Array.isArray(doc.attributes) ? doc.attributes : [];
    const properties = Array.isArray(doc.properties) ? doc.properties : [];
    const blackFields = Array.isArray(doc.black?.fields) ? doc.black.fields : [];
    const rawFields = Array.isArray(doc.fields) ? doc.fields : [];
    const usableRawFields = rawFields.filter(field => field.cppName && isUsefulCppType(field.cppType));
    const methods = deriveExpectedMethods(doc, {
        schemaRoot,
        family,
        includeInherited,
        className: meta.cppClass
    });

    const hasDetail = attributes.length > 0 || properties.length > 0 || blackFields.length > 0 || usableRawFields.length > 0 || methods.length > 0;
    if (!hasDetail)
    {
        return {
            fields: [],
            methods,
            fallback: {
                reason: "schema carries no field or method detail (interface/no-detail class)",
                shapeHash,
                isExposed
            },
            meta
        };
    }

    const fields = [];
    const seen = new Set();
    let inheritedSkipped = 0;
    // Rows this class's Carbon block maps for a member a base already exposes: written above the class (decorator-upgrade.md § 00).
    const inheritedRows = [];

    const pushExpected = (raw) =>
    {
        const identity = fieldIdentity(raw);
        if (!raw.name || seen.has(identity)) return;
        seen.add(identity);
        fields.push(raw);
    };

    if (attributes.length)
    {
        for (const attr of attributes)
        {
            const black = attr.black || null;
            const name = attr.blueName || roleKey(black?.names, "name") || stripMemberPrefix(attr.member);
            if (!name) continue;

            const declaredOn = attr.declaredOn || black?.declaredOn || null;
            const enumContextClass = declaredOn || className;
            if (
                !includeInherited &&
                declaredOn &&
                declaredOn !== meta.cppClass &&
                ownerExposesBlueField(schemaRoot, family, declaredOn, name)
            )
            {
                inheritedSkipped++;
                inheritedRows.push({ kind: "attribute", macro: attr.macro || "MAP_ATTRIBUTE", name, flags: unionFlags(attr.flags, black?.flags), chooser: attr.chooser || null });
                continue;
            }

            const member = attr.member || roleKey(black?.names, "memberPath") || roleKey(black?.names, "member");
            const flags = unionFlags(attr.flags, black?.flags);
            const notes = [];

            // Resolve the cppType from the black entry, the attribute, or the doc's own fields[]
            // so math value types wired as inlineObject still map to their math kinds.
            const fieldCppType = topLevelFieldFor(doc, member)?.cppType || null;
            const cppFallback = isUsefulCppType(attr.cppType) ? attr.cppType : fieldCppType;
            let kindInfo = inferKindFromBlack(black, cppFallback, name, schemaRoot, enumContextClass);
            let cppType = isUsefulCppType(black?.cppType) ? black.cppType : cppFallback;
            let defaultObj = attr.default || topLevelDefaultFor(doc, member);
            const leaf = member && member.includes(".")
                ? resolveMemberLeaf(doc, black, member, family, schemaRoot, declaredOn)
                : null;
            if (leaf?.default) defaultObj = leaf.default;

            // Dotted member path: the wire type describes the root struct, not the leaf.
            if (member && member.includes("."))
            {
                if (leaf)
                {
                    kindInfo = inferKindFromCpp(leaf.cppType, name, schemaRoot, enumContextClass);
                    cppType = leaf.cppType;
                }
                else if (INLINE_WIRE_TYPES.has(black?.wireType))
                {
                    kindInfo = { kind: "unknown" };
                    notes.push("unresolved member path");
                }
            }

            const parsedDefault = parseSchemaDefault(defaultObj, kindInfo.kind, {
                enumType: kindInfo.enumType,
                enumQualifiedName: kindInfo.enumQualifiedName,
                className: enumContextClass,
                schemaRoot
            });

            pushExpected(buildExpectedField({
                name, member, cppType, flags, kindInfo, parsedDefault, notes, macro: attr.macro || null, chooser: attr.chooser || null
            }));
        }
    }
    else if (blackFields.length)
    {
        for (const black of blackFields)
        {
            const name = roleKey(black.names, "name") || stripMemberPrefix(roleKey(black.names, "member"));
            if (!name) continue;
            const declaredOn = black.declaredOn || null;
            if (
                !includeInherited &&
                declaredOn &&
                declaredOn !== meta.cppClass &&
                ownerExposesBlueField(schemaRoot, family, declaredOn, name)
            )
            {
                inheritedSkipped++;
                continue;
            }
            const member = roleKey(black.names, "memberPath") || roleKey(black.names, "member");
            const flags = unionFlags(black.flags);
            const notes = [];

            const fieldCppType = topLevelFieldFor(doc, member)?.cppType || null;
            const cppFallback = isUsefulCppType(black.cppType) ? black.cppType : fieldCppType;
            const enumContextClass = black.declaredOn || className;
            let kindInfo = inferKindFromBlack(black, cppFallback, name, schemaRoot, enumContextClass);
            let cppType = cppFallback;
            let defaultObj = topLevelDefaultFor(doc, member);
            const leaf = member && member.includes(".")
                ? resolveMemberLeaf(doc, black, member, family, schemaRoot, black.declaredOn || null)
                : null;
            if (leaf?.default) defaultObj = leaf.default;

            if (member && member.includes("."))
            {
                if (leaf)
                {
                    kindInfo = inferKindFromCpp(leaf.cppType, name, schemaRoot, enumContextClass);
                    cppType = leaf.cppType;
                }
                else if (INLINE_WIRE_TYPES.has(black.wireType))
                {
                    kindInfo = { kind: "unknown" };
                    notes.push("unresolved member path");
                }
            }

            const parsedDefault = parseSchemaDefault(defaultObj, kindInfo.kind, {
                enumType: kindInfo.enumType,
                enumQualifiedName: kindInfo.enumQualifiedName,
                className: enumContextClass,
                schemaRoot
            });

            pushExpected(buildExpectedField({ name, member, cppType, flags, kindInfo, parsedDefault, notes }));
        }
    }
    else
    {
        for (const field of usableRawFields)
        {
            const exposure = subclassExposureFor(schemaRoot, meta.cppClass, field.cppName);
            const name = exposure?.blueName || stripMemberPrefix(field.cppName);
            if (!name) continue;
            const kindInfo = inferKindFromCpp(field.cppType, name, schemaRoot, className);
            const parsedDefault = parseSchemaDefault(field.default, kindInfo.kind, {
                enumType: kindInfo.enumType,
                enumQualifiedName: kindInfo.enumQualifiedName,
                className,
                schemaRoot
            });
            const notes = exposure?.flags ? [ "edit flags from subclass exposures" ] : [];
            const expected = buildExpectedField({
                name, member: field.cppName, cppType: field.cppType || null,
                flags: exposure?.flags || [], kindInfo, parsedDefault, notes
            });
            if (exposure?.conflict) expected.editFlagConflict = exposure.conflict;
            pushExpected(expected);
        }
    }

    const reviewedNativeFields = REVIEWED_NATIVE_FIELD_INCLUSIONS[className] || [];
    const includedNativeFields = [];
    const missingNativeFields = [];
    for (const cppName of reviewedNativeFields)
    {
        const field = usableRawFields.find(item => item.cppName === cppName);
        if (!field)
        {
            missingNativeFields.push(cppName);
            continue;
        }

        const name = stripMemberPrefix(field.cppName);
        const kindInfo = inferKindFromCpp(field.cppType, name, schemaRoot, className);
        const parsedDefault = parseSchemaDefault(field.default, kindInfo.kind, {
            enumType: kindInfo.enumType,
            enumQualifiedName: kindInfo.enumQualifiedName,
            className,
            schemaRoot
        });
        const before = fields.length;
        pushExpected(buildExpectedField({
            name,
            member: field.cppName,
            cppType: field.cppType || null,
            flags: [],
            kindInfo,
            parsedDefault,
            notes: ["reviewed native field inclusion"]
        }));
        if (fields.length !== before) includedNativeFields.push(cppName);
    }

    for (const property of properties)
    {
        const name = property.blueName || property.name || null;
        if (!name) continue;
        const declaredOn = property.declaredOn || null;
        if (
            !includeInherited &&
            declaredOn &&
            declaredOn !== meta.cppClass &&
            ownerExposesBlueField(schemaRoot, family, declaredOn, name, "property")
        )
        {
            inheritedSkipped++;
            inheritedRows.push({ kind: "property", macro: property.readOnly ? "MAP_PROPERTY_READONLY" : property.macro || "MAP_PROPERTY", name });
            continue;
        }

        const cppType = property.cppType || property.getterReturnType || property.setterParameterType || property.setterValueType || null;
        if (!isUsefulCppType(cppType)) continue;
        const kindInfo = inferKindFromCpp(cppType, name, schemaRoot, declaredOn || className);
        // A raw pointer is weak only as a stored member; a live accessor hands out the reference.
        if (kindInfo.kind === "rootWeak" && /\*\s*$/.test(normalizeCppType(cppType))) kindInfo.kind = "rootRef";
        // blueexposure/include/BlueExposureMacrosPython.h: MAP_PROPERTY is
        // READWRITE, MAP_PROPERTY_READONLY is READ and MAP_PROPERTY_PERSISTED is
        // READWRITE | PERSIST.
        const flags = property.readOnly
            ? ["READ"]
            : property.macro === "MAP_PROPERTY_PERSISTED" ? ["READWRITE", "PERSIST"] : ["READWRITE"];

        pushExpected(buildExpectedField({
            name,
            role: "property",
            getter: property.getter || null,
            setter: property.setter || null,
            getterReturnType: property.getterReturnType || null,
            setterParameterType: property.setterParameterType || property.setterValueType || null,
            member: property.getter || property.setter || null,
            cppType,
            flags,
            kindInfo,
            parsedDefault: { determinate: false, source: "property" },
            notes: ["Blue property"],
            macro: property.readOnly ? "MAP_PROPERTY_READONLY" : property.macro || "MAP_PROPERTY"
        }));
    }

    // Same-name native attributes and properties are distinct declarations.
    // Keep stored data off the live accessor so readers never invoke a setter.
    const propertyNames = new Set(fields.filter(field => field.role === "property").map(field => field.name));
    const storedKeys = new Set(fields.filter(field => field.role === "member").map(field => field.key));
    for (const field of fields)
    {
        if (field.role !== "member" || !propertyNames.has(field.name)) continue;
        const key = `_${field.name}`;
        if (storedKeys.has(key) || propertyNames.has(key))
        {
            throw withCode(new Error(`Cannot assign storage key ${key} for ${className}.${field.name}.`), "field-key-collision");
        }
        storedKeys.delete(field.key);
        storedKeys.add(key);
        field.key = key;
    }

    applySourceFieldOverrides(className, fields);
    // Carbon class-owned enums remain part of the class surface even when no
    // field on that class currently references them. Consumers may reference
    // the static vocabulary directly or project it onto another class.
    meta.ownedEnums = ownedEnumsForClass(className, schemaRoot);
    meta.referencedEnums = referencedEnumsForFields(
        fields,
        meta.ownedEnums,
        schemaRoot,
        className
    );
    meta.inheritedSkipped = inheritedSkipped;
    meta.inheritedRows = [ ...inheritedRows, ...(methods.inheritedRows || []) ];
    if (reviewedNativeFields.length)
    {
        meta.reviewedNativeFields = {
            included: includedNativeFields,
            missing: missingNativeFields
        };
    }
    return { fields, methods, fallback: null, meta };
}

// Enums a class's fields reference through @type.enum without owning them.
// Prefer an exact/class-scoped source declaration, then an unambiguous scanner
// catalog entry, then a bounded shared source vocabulary. No short-name choice
// is made between distinct scanner declarations.
function referencedEnumsForFields(fields, ownedEnums, schemaRoot = DEFAULT_SCHEMA_ROOT, className = null)
{
    const ownedIdentities = new Set((ownedEnums || []).map(enumCatalogIdentity).filter(Boolean));
    const ownedNames = new Set((ownedEnums || []).map(entry => entry.name));
    const resolved = [];
    const projectionIdentity = new Map((ownedEnums || []).map(entry => [
        entry.name,
        enumCatalogIdentity(entry) || `source:${entry.name}`
    ]));
    for (const field of fields)
    {
        const name = field.enumType;
        if (!name) continue;
        if (field.enumQualifiedName && ownedIdentities.has(field.enumQualifiedName)) continue;
        if (!field.enumQualifiedName && ownedNames.has(name)) continue;

        const matches = enumCatalog(schemaRoot).filter(entry =>
            Array.isArray(entry?.values) && (field.enumQualifiedName
                ? enumCatalogIdentity(entry) === field.enumQualifiedName
                : entry.name === name)
        );
        const catalogMatch = matches.length === 1
            ? matches[0]
            : matches.length > 1 && matches.every(entry =>
                JSON.stringify(entry.values) === JSON.stringify(matches[0].values))
                ? matches[0]
                : null;
        const classMatch = className && SOURCE_REFERENCED_ENUM_OVERRIDES[className]?.[name]
            ? sourceSharedEnum(name, className)
            : null;
        const match = classMatch || catalogMatch || sourceSharedEnum(name);
        if (!match) continue;

        const identity = enumCatalogIdentity(match);
        const prior = projectionIdentity.get(name);
        if (prior && prior !== identity)
        {
            const error = new Error(
                `${className || "class"} cannot project both ${prior} and ${identity} as enum static ${name}`
            );
            error.code = "enum-projection-collision";
            throw error;
        }
        if (prior) continue;
        projectionIdentity.set(name, identity);
        resolved.push({ ...match, name });
    }
    return resolved.sort((left, right) => left.name.localeCompare(right.name));
}

function sourceSharedEnum(name, className = null)
{
    const classValues = className
        ? SOURCE_REFERENCED_ENUM_OVERRIDES[className]?.[name]
        : null;
    const values = classValues || SOURCE_SHARED_ENUM_OVERRIDES[name];
    return values ? {
        name,
        qualifiedName: classValues ? `source:${className}::${name}` : `source:${name}`,
        ownerClass: null,
        values
    } : null;
}

// Exposed names are unique within a declaration role, not across roles.
function fieldIdentity(field)
{
    return `${field.role || "member"}:${field.name}`;
}

function buildExpectedField({ name, key = name, role = "member", member, getter = null, setter = null, getterReturnType = null, setterParameterType = null, cppType, flags, kindInfo, parsedDefault, notes, macro = null, chooser = null })
{
    const io = expectedIo(flags);
    return {
        name,
        key,
        role,
        member: member || null,
        getter,
        setter,
        getterReturnType,
        setterParameterType,
        cppType: cppType || null,
        flags: flags || [],
        macro,
        chooser,
        kind: kindInfo.kind,
        typeArg: kindInfo.arg || null,
        ...(kindInfo.binary ? { binary: true } : {}),
        ...(kindInfo.structure ? { structure: kindInfo.structure } : {}),
        enumType: kindInfo.enumType || null,
        enumQualifiedName: kindInfo.enumQualifiedName || null,
        enumRegisteredName: kindInfo.enumRegisteredName || null,
        enumOwnerClass: kindInfo.enumOwnerClass || null,
        rotationLike: kindInfo.kind === "quat",
        io: io.ioName,
        ioDecorators: io.decorators,
        editFlags: io.editFlags,
        notify: io.notify,
        default: parsedDefault,
        notes: notes || []
    };
}

function deriveExpectedMethods(doc, options = {})
{
    const methods = [];
    const seen = new Set();
    const schemaRoot = options.schemaRoot || DEFAULT_SCHEMA_ROOT;
    const family = options.family || doc.family || null;
    const includeInherited = Boolean(options.includeInherited);
    const className = options.className || doc.cppClass || doc.blueClass || null;
    methods.inheritedRows = [];

    for (const method of Array.isArray(doc.methods) ? doc.methods : [])
    {
        const blueMethod = Boolean(method.blueName || method.macro);
        const interfaceMethod = Boolean(method.interface || method.pureVirtual);
        if (!blueMethod && !interfaceMethod) continue;

        const name = method.blueName || method.target || null;
        if (!name || seen.has(name)) continue;
        if (
            !includeInherited &&
            !interfaceMethod &&
            method.declaredOn &&
            method.declaredOn !== className &&
            ownerExposesBlueMethod(schemaRoot, family, method.declaredOn, name)
        )
        {
            if (method.macro) methods.inheritedRows.push({ kind: "method", macro: method.macro, name });
            continue;
        }
        seen.add(name);
        methods.push({
            name,
            blueName: method.blueName || null,
            target: method.target || null,
            declaredOn: method.declaredOn || null,
            interface: method.interface || null,
            static: method.static ?? null,
            virtual: method.virtual ?? null,
            pureVirtual: method.pureVirtual ?? null,
            returnType: method.returnType || null,
            parameters: method.parameters || [],
            macro: method.macro || null,
            description: method.description || null
        });
    }

    return methods;
}

// ---------------------------------------------------------------------------
// Class-file parsing
// ---------------------------------------------------------------------------

function normalizeSource(text)
{
    return String(text).replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}

// String-aware comment stripper. Length-preserving: comment characters become spaces and
// newlines are preserved, so character offsets and line numbers stay identical to the input.
function stripComments(src, jsdocs = null)
{
    const out = new Array(src.length);
    let i = 0;
    const n = src.length;
    let quote = null;
    const blank = (index) => { out[index] = src[index] === "\n" ? "\n" : " "; };

    while (i < n)
    {
        const c = src[i];
        const d = src[i + 1];
        if (quote)
        {
            out[i] = c;
            if (c === "\\") { out[i + 1] = src[i + 1] ?? ""; i += 2; continue; }
            if (c === quote) quote = null;
            i++;
            continue;
        }
        if (c === '"' || c === "'" || c === "`") { quote = c; out[i] = c; i++; continue; }
        if (c === "/" && d === "/")
        {
            while (i < n && src[i] !== "\n") { blank(i); i++; }
            continue;
        }
        if (c === "/" && d === "*")
        {
            const start = i;
            const isJsdoc = src[i + 2] === "*";
            blank(i); blank(i + 1); i += 2;
            while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { blank(i); i++; }
            if (i < n)
            {
                blank(i); blank(i + 1); i += 2;
                if (isJsdoc && jsdocs) jsdocs.push({ start, end: i, text: src.slice(start + 3, i - 2) });
            }
            continue;
        }
        out[i] = c;
        i++;
    }
    return out.join("");
}

function bracketsBalanced(str)
{
    let depth = 0;
    let quote = null;
    for (let i = 0; i < str.length; i++)
    {
        const c = str[i];
        if (quote)
        {
            if (c === "\\") { i++; continue; }
            if (c === quote) quote = null;
            continue;
        }
        if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
        if (c === "(" || c === "[" || c === "{") depth++;
        else if (c === ")" || c === "]" || c === "}") depth--;
    }
    return depth === 0;
}

function statementComplete(stmt)
{
    if (!bracketsBalanced(stmt)) return false;
    return /;\s*$/.test(stmt) || /\}\s*$/.test(stmt);
}

// Decorators may be namespaced through a schema object (e.g. @schema.type.float32);
// the last two segments are the namespace (`type`/`io`/`schema`) and the kind.
const DECOR_LEAD_RE = /^@(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*(\([\s\S]*?\))?/;
// An object type's array (`@type.object.embed.array("X")`, also `ref`, `ref.weak`, `weak`) and the unowned reference
// (`@type.object.ref.weak("X")`) run three or four segments deep; the last two alone would read as namespace `embed`.
const OBJECT_ARRAY_LEAD_RE = /^@(?:[A-Za-z_$][\w$]*\.)*object\.(?:embed|ref|weak)(?:\.weak)?\.array\s*\(/;
const OBJECT_REF_WEAK_LEAD_RE = /^@(?:[A-Za-z_$][\w$]*\.)*object\.ref\.weak\s*\(/;
const FIELD_RE = /^(?:(?:public|private|protected|readonly|declare|override|accessor)\s+)*(#?[A-Za-z_$][\w$]*|\[[^\]]+\])\s*(?::\s*([^=]+?))?\s*=\s*([\s\S]*?);\s*$/;
const METHOD_RE = /^(?:(?:public|private|protected|override|async)\s+)*(#?[A-Za-z_$][\w$]*|\[[^\]]+\])\s*\(/;

/**
 * Parse a runtime class file. Returns:
 *   { className, base, fields:[{name, kind, typeArg, kinds[], ioNames[], notify, default, annotation, line, hasType, hasIo}],
 *     methods:[{name, line, carbonNames[], carbonOriginalNames[], implNames[], implStatusNames[], hasCarbon, hasImpl, hasReason}],
 *     helpers:[names], define:{className, family, carbon, modelledOn} }
 * Throws Error(code="class-file-unparseable") if no class is found.
 */
export function parseClassFile(rawText, options = {})
{
    const text = normalizeSource(rawText);
    const jsdocs = [];
    const src = stripComments(text, jsdocs);
    const generated = /\/\/\s*Generated by format-carbon carbon-class --emit/i.test(text);

    const classMatch = src.match(/export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([A-Za-z_$][\w$.]*))?/);
    if (!classMatch)
    {
        throw withCode(new Error(`No 'export class' declaration found in ${options.filePath || "class file"}.`), "class-file-unparseable");
    }
    const classNameFromDecl = classMatch[1];
    const base = classMatch[2] || null;
    const lineage = parseClassLineage(src, classNameFromDecl, classMatch.index);

    const define = parseDefine(src);
    const className = define.className || classNameFromDecl;

    // Slice the class body by brace balance from the first `{` after the class match.
    const bodyOpen = src.indexOf("{", classMatch.index + classMatch[0].length);
    const body = bodyOpen >= 0 ? sliceBalanced(src, bodyOpen) : "";

    const fields = [];
    const methods = [];
    const helpers = [];

    const lineOffsets = buildLineOffsets(text);
    const bodyStartLine = bodyOpen >= 0 ? lineForOffset(lineOffsets, bodyOpen) : 1;

    const rawLines = body.split("\n");
    const bodyOffsets = buildLineOffsets(body);
    let pending = [];
    let pendingDoc = "";
    let lineNo = bodyStartLine;

    for (let idx = 0; idx < rawLines.length; idx++)
    {
        const physicalLine = bodyStartLine + idx;
        let line = rawLines[idx].trim();
        if (!line) continue;
        const statementOffset = bodyOpen + 1 + bodyOffsets[idx] + rawLines[idx].indexOf(line);

        // A decorator whose argument spans lines (e.g. @type.array({\n ... })) must be
        // joined before stripping, otherwise the tail swallows the following field.
        while (line.startsWith("@") && !bracketsBalanced(line) && idx + 1 < rawLines.length)
        {
            idx++;
            line += " " + rawLines[idx].trim();
        }

        // Strip any leading decorators from this physical line.
        let matchedDecorator = true;
        while (matchedDecorator && line.length)
        {
            const dm = line.match(DECOR_LEAD_RE);
            if (dm)
            {
                if (!pending.length) pendingDoc = attachedJsdoc(text, jsdocs, statementOffset);
                let namespace = dm[1] === "types" ? "type" : dm[1];
                let name = dm[2];
                if (namespace === "object" && { ref: "rootRef", weak: "rootWeak", embed: "root" }[name])
                {
                    namespace = "type";
                    name = { ref: "rootRef", weak: "rootWeak", embed: "root" }[name];
                }
                else if (OBJECT_ARRAY_LEAD_RE.test(line))
                {
                    // The class is the first argument, as `type.array("X")` takes it.
                    namespace = "type";
                    name = "array";
                }
                else if (OBJECT_REF_WEAK_LEAD_RE.test(line))
                {
                    namespace = "type";
                    name = "rootRef";
                }
                if (namespace === "be")
                {
                    pending.push(...beDecoratorRecords(name, dm[3] ? dm[3].slice(1, -1).trim() : ""));
                    line = line.slice(dm[0].length).trim();
                    continue;
                }
                // `@blue.abstract` is a Carbon pure virtual: Carbon's method stamp
                // plus implementation status `abstract`.
                if (namespace === "blue" && name === "abstract")
                {
                    pending.push({ ns: "carbon", name: "method", arg: undefined });
                    namespace = "impl";
                }
                // `@blue.attribute` is `@meta.mapAttribute` (Carbon's MAP_ATTRIBUTE exposed
                // name) stamped as Carbon's; both declare the same stored-member record.
                // `@blue.property` is `@meta.property` (MAP_PROPERTY*) the same way.
                else if (namespace === "blue" && (name === "attribute" || name === "property")) namespace = "meta";
                // Public spelling changes do not change the comparison records.
                else if (namespace === "blue") namespace = ["method", "renamed", "contextual", "inherit", "mapInterface", "interfaceTable"].includes(name) ? "carbon" : "edit";
                // `@meta.renamed("X")` marks a Carbon method ported under another name.
                if (namespace === "meta" && name === "renamed") namespace = "carbon";
                // The generic flags (`@meta.readwrite`, ...) set the same edit record without the Carbon stamp.
                if (namespace === "meta" && Object.hasOwn(EDIT_DECORATOR_FLAGS, name)) namespace = "edit";
                if (namespace === "meta" && (name === "ours" || name === "reason" || IMPLEMENTATION_STATUS_NAMES.has(name)))
                {
                    namespace = "impl";
                    if (name === "ours") name = "custom";
                }
                pending.push({
                    ns: namespace,
                    name,
                    arg: dm[3] ? dm[3].slice(1, -1).trim() : undefined
                });
                line = line.slice(dm[0].length).trim();
            }
            else
            {
                matchedDecorator = false;
            }
        }
        if (!line) continue;

        // Accumulate a full statement (field decls / methods may span lines).
        let stmt = line;
        let consumed = idx;
        while (!statementComplete(stmt) && consumed + 1 < rawLines.length)
        {
            consumed++;
            stmt += " " + rawLines[consumed].trim();
        }
        idx = consumed;

        const handled = handleStatement(stmt, pending, physicalLine, fields, methods, helpers, pendingDoc);
        void handled;
        pending = [];
        pendingDoc = "";
        void lineNo;
    }

    return { className, jsClassName: classNameFromDecl, base, lineage, define, fields, methods, helpers, generated };
}

// Two spellings, because the runtime has two. `@meta.define({ ... })` is the
// decorator; `meta.define(Class, { ... })` is the same metadata as a call,
// used where a file must stay parseable by raw Node - the abstraction layer is
// imported straight from source by its tests, and decorator syntax would break
// every one of them. A tool that reads only the decorator sees the whole AL as
// undeclared.
//
// `carbon` NAMES THE DONOR when the JS class name is not the Carbon one. The AL
// carries a backend suffix its donor does not have - Carbon compiles one backend
// so its stub and metal classes are both `TrinityALImpl::Tr2TextureAL`, while we
// ship every backend together - so `Tr2TextureALStub` declares
// `carbon: "Tr2TextureAL"` and that is what a schema lookup should follow.
// `modelledOn` is the deliberate opposite: a class that does NOT replicate its
// donor, and should not be compared against one.
function parseDefine(src)
{
    // `blue.define` stamps a Carbon class, `meta.define` declares ours; `donors`
    // names the Carbon class a renamed port replicates (blue) or the classes ours is built from (meta).
    // § 00 forms: `be.define`, `be.interface` and `meta.carbon` take the registered name, as a decorator or as the call `be.define("X")(Class)`;
    // `blue.define` and `meta.define` stay readable.
    const decorator = src.match(/@(?:[A-Za-z_$][\w$]*\.)*(type|types|meta|blue|be)\.(define|carbon|interface)\(\s*(\{[\s\S]*?\}|"[^"]*"|'[^']*'|[A-Za-z_$][\w$]*)\s*\)/)
        ?? src.match(/^(meta|be|exposure)\.(define|carbon|interface)\(\s*("[^"]*"|'[^']*')\s*\)\(\s*[A-Za-z_$][\w$]*\s*\)/m);
    // The call: `meta.define(Class, { ... })` (`be.` for Carbon's). A bare `define(` is any helper of that name.
    const call = src.match(/(?<![\w$.])(meta|be)\.define\(\s*[A-Za-z_$][\w$]*\s*,\s*(\{[\s\S]*?\})\s*\)/);
    const match = decorator ?? call;
    const empty = { className: null, carbon: null, modelledOn: null, blue: false };
    if (!match) return empty;
    const verb = decorator ? decorator[2] : "define";
    const owner = decorator ? decorator[1] : call[1];
    const blue = owner === "blue" || owner === "be" || owner === "exposure";
    const arg = (decorator ? decorator[3] : call[2]).trim();
    if (arg.startsWith("{"))
    {
        const nameMatch = arg.match(/\bname\s*:\s*["']([^"']+)["']/);
        const carbonMatch = arg.match(/\bcarbon\s*:\s*["']([^"']+)["']/);
        const modelledMatch = arg.match(/\bmodelledOn\s*:\s*["']([^"']+)["']/);
        const donorMatch = arg.match(/\bdonors\s*:\s*\[\s*["']([^"']+)["']/);
        // A qualified donor keeps only its class: `ImageIO::BitmapDimensions`
        // is catalogued as `BitmapDimensions`.
        const donor = donorMatch ? donorMatch[1].split("::").pop() : null;
        return {
            className: nameMatch ? nameMatch[1] : null,
            carbon: carbonMatch ? carbonMatch[1].split("::").pop() : blue ? donor : null,
            modelledOn: modelledMatch ? modelledMatch[1].split("::").pop() : blue ? null : donor,
            blue
        };
    }
    if (arg.startsWith('"') || arg.startsWith("'"))
    {
        const name = arg.slice(1, -1);
        return { ...empty, className: name, carbon: verb === "carbon" ? name.split("::").pop() : null, blue };
    }
    // Identifier -> resolve `const <ID> = "...";`
    const constMatch = src.match(new RegExp(`const\\s+${arg}\\s*=\\s*["']([^"']+)["']`));
    return { ...empty, className: constMatch ? constMatch[1] : null, blue };
}

function handleStatement(stmt, pending, line, fields, methods, helpers, jsdoc)
{
    const trimmed = stmt.trim();

    // Static members and constructors are helpers, not instance declarations.
    if (/^(?:static|constructor)\b/.test(trimmed))
    {
        const nameMatch = trimmed.match(/(?:static)?\s*([A-Za-z_$][\w$]*)/);
        if (nameMatch) helpers.push(nameMatch[1]);
        return false;
    }

    const accessorMatch = trimmed.match(/^(get|set)\s+(#?[A-Za-z_$][\w$]*|\[[^\]]+\])\s*\(/);
    if (accessorMatch)
    {
        const key = normalizeFieldName(accessorMatch[2]);
        helpers.push(key);
        const field = buildParsedField(key, null, "", pending, line, "property");
        const previous = fields.find(item => item.role === field.role && item.key === key);
        if (previous)
        {
            // The two JS accessors describe the same live property. They must
            // not merge with a stored member exposing the same Blue name.
            if (pending.some(d => d.ns === "meta" && (d.name === "member" || d.name === "property")))
            {
                previous.name = field.name;
                if (field.index !== undefined) previous.index = field.index;
            }
            previous.kinds = [...new Set([...previous.kinds, ...field.kinds])];
            previous.ioNames = [...new Set([...previous.ioNames, ...field.ioNames])];
            previous.editFlags = [...new Set([...previous.editFlags, ...field.editFlags])];
            previous.kind ||= field.kind;
            previous.typeArg ||= field.typeArg;
            previous.type ||= field.type;
            previous.enumArg ||= field.enumArg;
            previous.hasType ||= field.hasType;
            previous.hasIo ||= field.hasIo;
            previous.notify ||= field.notify;
            previous.propertyDeclared ||= field.propertyDeclared;
            previous.persisted ||= field.persisted;
            previous[accessorMatch[1]] = true;
            derivePropertyFlags(previous);
        }
        else
        {
            field[accessorMatch[1]] = true;
            derivePropertyFlags(field);
            fields.push(field);
        }
        return true;
    }

    const fieldMatch = trimmed.match(FIELD_RE);
    if (fieldMatch)
    {
        fields.push(buildParsedField(
            normalizeFieldName(fieldMatch[1]),
            fieldMatch[2] ? fieldMatch[2].trim() : null,
            fieldMatch[3].trim(),
            pending,
            line,
            /^accessor\s/.test(trimmed) ? "property" : "member"
        ));
        return true;
    }

    const methodMatch = trimmed.match(METHOD_RE);
    if (methodMatch)
    {
        const name = normalizeFieldName(methodMatch[1]);
        helpers.push(name);
        methods.push(buildParsedMethod(name, pending, line, jsdoc, jsParameterNames(trimmed)));
        return false;
    }

    const nameMatch = trimmed.match(/^([A-Za-z_$][\w$]*)/);
    if (nameMatch) helpers.push(nameMatch[1]);
    return false;
}

const BE_FLAG_DECORATORS = { READ: "read", WRITE: "write", READWRITE: "readwrite", NOTIFY: "notify", HIDDEN: "hidden", PERSIST: "persist", RPERSIST: "rpersist", PERSISTONLY: "persistOnly" };

/**
 * One `@be.*` decorator as the records its legacy spelling produced: the flag expression becomes the `edit` decorators,
 * the exposed name and index become the member or property declaration, a method row becomes the Carbon method stamp.
 */
function beDecoratorRecords(name, argText)
{
    const args = splitTopLevelArgs(argText);
    const flagRecords = expression => [ ...String(expression || "").matchAll(/\bbe\.([A-Z]+)\b/g) ]
        .filter(match => BE_FLAG_DECORATORS[match[1]])
        .map(match => ({ ns: "edit", name: BE_FLAG_DECORATORS[match[1]], arg: undefined }));
    if (name === "mapAttribute") return [ ...flagRecords(args[0]), { ns: "meta", name: "attribute", arg: args[1] } ];
    if (name === "mapAttributeWithChooser") return [ ...flagRecords(args[0]), { ns: "meta", name: "attribute", arg: args[2] } ];
    if (name === "mapAttribute__Index") return [ ...flagRecords(args[0]), { ns: "meta", name: "attribute", arg: `${args[1]}, { index: ${args[2]} }` } ];
    if (name === "mapProperty" || name === "mapPropertyReadOnly") return [ { ns: "meta", name: "property", arg: args[0] } ];
    if (name === "mapPropertyPersisted") return [ { ns: "meta", name: "property", arg: `${args[0] ?? "undefined"}, { persisted: true }` } ];
    if (name.startsWith("mapMethod")) return [ { ns: "carbon", name: "method", arg: undefined } ];
    return [];
}

function buildParsedField(key, annotation, initializer, pending, line, defaultRole)
{
    // enum/hideInherited describe a type declaration, and binary its storage, but none is a type kind.
    const typeDecorators = pending.filter(d => d.ns === "type"
        && d.name !== "define" && d.name !== "enum" && d.name !== "hideInherited" && d.name !== "binary");
    const binary = pending.some(d => d.ns === "type" && d.name === "binary");
    const ioDecorators = pending.filter(d => d.ns === "edit");
    const enumDecorators = pending.filter(d => (d.ns === "type" || d.ns === "schema") && d.name === "enum");
    const declaration = pending.find(d => d.ns === "meta" && (d.name === "attribute" || d.name === "property"));
    const args = declaration?.arg === undefined ? [] : splitTopLevelArgs(declaration.arg);
    // `property(undefined, { persisted: true })` keeps the accessor key as its name.
    const name = args.length && args[0] !== "undefined" ? stripQuotes(args[0]) : key;
    const index = args[1]?.match(/\bindex\s*:\s*(\d+)/);
    const propertyDeclared = declaration?.name === "property";
    const persisted = propertyDeclared && /\bpersisted\s*:\s*true\b/.test(args[1] || "");
    const typeDecorator = typeDecorators[0];
    const collection = ["list", "array"].includes(typeDecorator?.name);
    const typeArgs = typeDecorator?.arg === undefined ? []
        : collection ? splitTopLevelArgs(typeDecorator.arg) : [typeDecorator.arg];
    const typeOptions = collection && typeArgs[1] ? parseTypeArg(typeArgs[1]) : null;
    // resource is authoring syntax for one canonical object reference fact,
    // not a distinct runtime kind or an edit/persistence flag.
    const resource = typeDecorator?.name === "resource";
    const kind = resource ? "rootRef" : typeDecorator?.name || null;
    const typeArg = typeArgs.length ? parseTypeArg(typeArgs[0]) : null;
    return {
        name,
        key,
        role: declaration ? (declaration.name === "attribute" ? "member" : declaration.name) : defaultRole,
        ...(index ? { index: Number(index[1]) } : {}),
        annotation,
        line,
        kinds: typeDecorators.map(d => d.name === "resource" ? "rootRef" : d.name),
        kind,
        typeArg,
        ...(binary ? { binary: true } : {}),
        ...(resource ? { type: { kind: "rootRef", className: typeArg, runtimeOnly: true } } : {}),
        ...(typeOptions && Object.hasOwn(typeOptions, "structure") ? { structure: typeOptions.structure } : {}),
        ioNames: ioDecorators.filter(d => d.name !== "notify").map(d => d.name),
        notify: ioDecorators.some(d => d.name === "notify"),
        editFlags: actualEditFlags(ioDecorators.map(d => d.name)),
        enumArg: (() => {
            const enumDecorator = enumDecorators[0];
            return enumDecorator && enumDecorator.arg !== undefined ? stripQuotes(enumDecorator.arg) : null;
        })(),
        hasType: typeDecorators.length > 0,
        hasIo: ioDecorators.length > 0,
        ...(propertyDeclared ? { propertyDeclared: true, persisted } : {}),
        default: parseJsDefault(initializer, kind)
    };
}

/**
 * A declared property's flags are derived, never written (runtime
 * VarEntry.create__Member's property rows; BlueExposureMacrosPython.h:182-230):
 * READ, WRITE when it has a setter, PERSIST when persisted.
 */
function derivePropertyFlags(field)
{
    if (!field.propertyDeclared) return;
    field.editFlags = EDIT_FLAG_ORDER.filter(flag => flag === "READ"
        || (flag === "WRITE" && field.set === true)
        || (flag === "PERSIST" && field.persisted));
    field.ioNames = editDecoratorsFor(field.editFlags);
    field.hasIo = true;
}

/** Returns only the real JSDoc immediately preceding this decorator run. */
function attachedJsdoc(source, docs, offset)
{
    for (let index = docs.length - 1; index >= 0; index--)
    {
        const doc = docs[index];
        if (doc.end > offset) continue;
        return source.slice(doc.end, offset).trim() ? "" : doc.text;
    }
    return "";
}

/** Accepts a nonempty status-matching prose paragraph before JSDoc tags. */
function hasJsdocReason(doc, statuses)
{
    const paragraphs = [];
    let paragraph = [];
    for (const raw of String(doc ?? "").split("\n"))
    {
        const line = raw.trim().replace(/^\*\s?/u, "").trim();
        if (line.startsWith("@")) break;
        if (!line)
        {
            paragraphs.push(paragraph.join(" "));
            paragraph = [];
        }
        else paragraph.push(line);
    }
    paragraphs.push(paragraph.join(" "));
    return paragraphs.some(text =>
    {
        const match = text.match(/^(Adapted|Custom):\s*(\S.*)$/u);
        return match && statuses.includes(match[1].toLowerCase());
    });
}

/**
 * Parameter names of a method statement, for overload matching by arity.
 * @param {string} statement The method's first statement text.
 * @returns {string[]} Parameter names; a rest parameter keeps its `...`.
 */
function jsParameterNames(statement)
{
    const open = statement.indexOf("(");
    if (open < 0) return [];
    let depth = 0, end = -1;
    for (let i = open; i < statement.length; i++)
    {
        if ("([{".includes(statement[i])) depth++;
        else if (")]}".includes(statement[i]) && --depth === 0) { end = i; break; }
    }
    const list = statement.slice(open + 1, end < 0 ? undefined : end).trim();
    if (!list) return [];
    const parts = [];
    let current = "";
    depth = 0;
    for (const char of list)
    {
        if ("([{".includes(char)) depth++;
        else if (")]}".includes(char)) depth--;
        if (char === "," && depth === 0) { parts.push(current); current = ""; continue; }
        current += char;
    }
    parts.push(current);
    return parts.map(part => part.split("=")[0].trim()).filter(Boolean);
}

function buildParsedMethod(name, pending, line, jsdoc, parameters = [])
{
    const carbonDecorators = pending.filter(d => d.ns === "carbon");
    const implDecorators = pending.filter(d => d.ns === "impl");
    const implStatusNames = implDecorators
        .map(d => d.name)
        .filter(name => IMPLEMENTATION_STATUS_NAMES.has(name));
    return {
        name,
        line,
        parameters,
        carbonNames: carbonDecorators.map(d => d.name),
        carbonOriginalNames: carbonDecorators
            .filter(d => d.name === "renamed" && d.arg !== undefined)
            .map(d => stripQuotes(d.arg)),
        implNames: implDecorators.map(d => d.name),
        implStatusNames,
        hasCarbon: carbonDecorators.some(d => d.name === "method" || d.name === "renamed"),
        hasImpl: implStatusNames.length > 0,
        hasReason: hasJsdocReason(jsdoc, implStatusNames) || implDecorators.some(d => d.name === "reason")
    };
}

const IMPLEMENTATION_STATUS_NAMES = new Set([
    "abstract",
    "adapted",
    "custom",
    "implemented",
    "noop",
    "notImplemented",
    "notSupported"
]);

function normalizeFieldName(rawName)
{
    if (rawName.startsWith("["))
    {
        const inner = rawName.slice(1, -1).trim();
        return stripQuotes(inner);
    }
    return rawName;
}

// A @type decorator argument is either a quoted/bare name or an options object
// (e.g. @type.array({ kind: "root", className: "Tr2CurveScalarKey" })).
function parseTypeArg(value)
{
    const trimmed = String(value).trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}"))
    {
        try { return JSON.parse(trimmed); }
        catch { /* Hand-authored descriptors may use unquoted keys. */ }
        // Parse only data literals, never evaluate decorator source. Retain
        // every descriptor key, including nested item/value descriptors.
        const result = {};
        for (const entry of splitTopLevelArgs(trimmed.slice(1, -1)))
        {
            if (!entry.trim()) continue;
            const match = entry.match(/^\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_$][\w$]*)\s*:\s*([\s\S]+)$/);
            if (!match) return trimmed;
            Object.defineProperty(result, stripQuotes(match[1]), {
                value: parseTypeArg(match[2]), enumerable: true, configurable: true, writable: true
            });
        }
        return result;
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]"))
    {
        return splitTopLevelArgs(trimmed.slice(1, -1)).filter(part => part.trim()).map(parseTypeArg);
    }
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    if (trimmed === "null") return null;
    if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number(trimmed);
    if (trimmed.startsWith('"'))
    {
        try { return JSON.parse(trimmed); }
        catch { return trimmed; }
    }
    return stripQuotes(trimmed);
}

// Emitted decorator aliases: a built-in value name in a collection remains
// a value; only class names denote references.
const TYPE_ARG_KIND_ALIASES = Object.freeze({
    bool: "boolean", float: "float32", double: "float64",
    vec2: "vector2", vec3: "vector3", vec4: "vector4",
    quat: "quaternion", mat3: "matrix3", mat4: "matrix4"
});

function normalizedTypeArg(value, collection = false)
{
    if (collection && typeof value === "string")
    {
        const kind = TYPE_ARG_KIND_ALIASES[value] || value;
        const known = KNOWN_TYPE_KINDS.has(value) || Object.values(TYPE_ARG_KIND_ALIASES).includes(kind) || kind === "enum";
        value = known ? { kind } : { kind: "rootRef", className: value };
    }
    if (typeof value === "string") return stripStructureSuffix(value);
    if (Array.isArray(value)) return value.map(item => item && typeof item === "object" ? normalizedTypeArg(item) : item);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key,
        key === "className" ? stripStructureSuffix(value[key])
            : key === "kind" ? TYPE_ARG_KIND_ALIASES[value[key]] || value[key]
            : key === "itemType" || key === "valueType" ? normalizedTypeArg(value[key], true)
            : value[key] && typeof value[key] === "object" ? normalizedTypeArg(value[key]) : value[key]
    ]));
}

// Layouts are exact ABI data: normalize key order only, never member order,
// names, offsets, widths, or padding.
function normalizedStructure(value)
{
    if (Array.isArray(value)) return value.map(normalizedStructure);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalizedStructure(value[key])]));
}

function stripQuotes(value)
{
    const trimmed = String(value).trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
    {
        return trimmed.slice(1, -1);
    }
    return trimmed;
}

const HELPER_CREATE_DEFAULT = {
    vec2: [0, 0], vec3: [0, 0, 0], vec4: [0, 0, 0, 0], quat: [0, 0, 0, 1],
    mat3: IDENTITY_MAT3, mat4: IDENTITY_MAT4
};

// Parse a JS initializer expression into { determinate, value } | { determinate:false, raw }.
function parseJsDefault(raw, kind)
{
    const trimmed = String(raw).trim();
    if (trimmed === "") return { determinate: false, raw: "" };

    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
    {
        return { determinate: true, value: stripQuotes(trimmed) };
    }
    if (trimmed === "true") return { determinate: true, value: true };
    if (trimmed === "false") return { determinate: true, value: false };
    if (trimmed === "null") return { determinate: true, value: null };
    if (trimmed === "undefined") return { determinate: true, value: null };
    if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return { determinate: true, value: Number(trimmed) };
    if (/^-?\d+n$/.test(trimmed)) return { determinate: true, value: Number(trimmed.slice(0, -1)) };

    if (trimmed.startsWith("["))
    {
        const inner = trimmed.slice(1, -1).trim();
        if (inner === "") return { determinate: true, value: [] };
        const parts = splitTopLevelArgs(inner);
        if (parts.every(part => /^-?(?:\d+\.?\d*|\.\d+)$/.test(part)))
        {
            return { determinate: true, value: parts.map(Number) };
        }
        return { determinate: false, raw: trimmed };
    }

    if (/^new\s+Map\s*\(\s*\)$/.test(trimmed)) return { determinate: true, value: { __container: "map" } };
    if (/^new\s+Set\s*\(\s*\)$/.test(trimmed)) return { determinate: true, value: { __container: "set" } };
    const factoryMatch = trimmed.match(/^new\s+([A-Za-z_$][\w$]*)\s*\(\s*\)$/);
    if (factoryMatch) return { determinate: true, value: { __factory: factoryMatch[1] } };

    const createMatch = trimmed.match(/^(vec2|vec3|vec4|quat|mat3|mat4)\.create\(\s*\)$/);
    if (createMatch)
    {
        return { determinate: true, value: HELPER_CREATE_DEFAULT[createMatch[1]].slice() };
    }
    // color.createLinear is current; vec4.createLinear is the pre-2026-09-08
    // spelling still present in older hand files.
    if (/^(?:color|vec4)\.createLinear\(\s*\)$/.test(trimmed))
    {
        return { determinate: true, value: [0, 0, 0, 1] };
    }
    const fromValuesMatch = trimmed.match(/^(?:vec2|vec3|vec4|quat|mat3|mat4)\.fromValues\(([^)]*)\)$/);
    if (fromValuesMatch)
    {
        const parts = splitTopLevelArgs(fromValuesMatch[1]);
        if (parts.every(part => /^-?(?:\d+\.?\d*|\.\d+)$/.test(part)))
        {
            return { determinate: true, value: parts.map(Number) };
        }
    }
    const numMatch = trimmed.match(/^num\.[a-z0-9]+\(\s*(-?[\d.]+)\s*\)$/i);
    if (numMatch) return { determinate: true, value: Number(numMatch[1]) };

    void kind;
    return { determinate: false, raw: trimmed };
}

function buildLineOffsets(text)
{
    const offsets = [0];
    for (let i = 0; i < text.length; i++)
    {
        if (text[i] === "\n") offsets.push(i + 1);
    }
    return offsets;
}

function lineForOffset(offsets, offset)
{
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi)
    {
        const mid = (lo + hi + 1) >> 1;
        if (offsets[mid] <= offset) lo = mid;
        else hi = mid - 1;
    }
    return lo + 1;
}

function sliceBalanced(src, openIndex)
{
    let depth = 0;
    let quote = null;
    for (let i = openIndex; i < src.length; i++)
    {
        const c = src[i];
        if (quote)
        {
            if (c === "\\") { i++; continue; }
            if (c === quote) quote = null;
            continue;
        }
        if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
        if (c === "{") depth++;
        else if (c === "}")
        {
            depth--;
            if (depth === 0) return src.slice(openIndex + 1, i);
        }
    }
    return src.slice(openIndex + 1);
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

const STRING_ALIASES = new Set(["string", "path", "expression"]);
// The wide pair: std::wstring reads Black's wide string table, so it never matches a narrow kind.
const WIDE_STRING_ALIASES = new Set(["wstring", "wpath"]);
const LIST_ALIASES = new Set(["list", "array"]);

// Explicit expected records may carry the canonical reference descriptor.
// Keep it intact while adapting to the tool's existing kind/typeArg view;
// native schema derivation never infers the runtime-only fact.
function explicitReferenceField(field)
{
    return field.type?.kind === "rootRef"
        ? { ...field, kind: "rootRef", typeArg: field.type.className ?? null }
        : field;
}

// Returns { match:boolean, info?:string }
function kindsCompatible(expected, actualKind)
{
    const expKind = expected.kind;
    if (expKind === actualKind) return { match: true };
    if (STRING_ALIASES.has(expKind) && STRING_ALIASES.has(actualKind)) return { match: true };
    if (WIDE_STRING_ALIASES.has(expKind) && WIDE_STRING_ALIASES.has(actualKind)) return { match: true };
    if (LIST_ALIASES.has(expKind) && LIST_ALIASES.has(actualKind)) return { match: true };
    // vec4 <-> quat only when schema field is rotation-like (i.e. expected kind is quat).
    if (expKind === "quat" && actualKind === "vec4") return { match: true };
    if (expKind === "vec4" && actualKind === "quat") return { match: false };
    // color <-> vec4 is an info-level compatibility.
    if ((expKind === "color" && actualKind === "vec4") || (expKind === "vec4" && actualKind === "color"))
    {
        return { match: true, info: "color≈vec4" };
    }
    // enum expected (int32) accepts int32/uint32 in file.
    if (expected.enumType && (actualKind === "int32" || actualKind === "uint32")) return { match: true };
    return { match: false };
}

function defaultsEqual(a, b)
{
    if (Array.isArray(a) && Array.isArray(b))
    {
        if (a.length !== b.length) return false;
        return a.every((value, index) => Object.is(Number(value), Number(b[index])));
    }
    if (a && b && typeof a === "object" && typeof b === "object" && a.__container && b.__container)
    {
        return a.__container === b.__container;
    }
    if (a && b && typeof a === "object" && typeof b === "object" && a.__factory && b.__factory)
    {
        return a.__factory === b.__factory;
    }
    if (typeof a === "number" && typeof b === "number") return Object.is(a, b);
    return Object.is(a, b);
}

/**
 * Compare expected fields and methods against a parsed class file.
 * Returns { class, family, schemaPath, filePath, shapeHash, fields, methods, summary, fallback }.
 */
export function compareClass(expected, parsed, options = {})
{
    const allowExtra = Boolean(options.allowExtra);
    const strict = Boolean(options.strict);
    const strictIo = Boolean(options.strictIo) || strict;
    const strictDefaults = Boolean(options.strictDefaults) || strict;

    const meta = expected.meta || {};
    const results = [];
    addClassPolicyResults(results, meta, parsed, options);

    // File fields that carry a @type or @io decorator are "data" fields.
    const dataFields = parsed.fields.filter(field => field.hasType || field.hasIo);
    const dataByName = new Map(dataFields.map(field => [fieldIdentity(field), field]));
    const undecoratedByName = new Map(parsed.fields.filter(field => !field.hasType && !field.hasIo).map(field => [fieldIdentity(field), field]));

    // Interface / no-field fallback: never silently pass.
    if (expected.fallback)
    {
        for (const field of dataFields)
        {
            results.push(makeExtraResult(field, allowExtra, strict));
        }
        const methodResults = compareStructure(results, expected, parsed, options);
        const summary = summarize([...results, ...methodResults]);
        return {
            class: meta.className || parsed.className || null,
            family: meta.family || null,
            shapeHash: meta.shapeHash || null,
            fields: results,
            methods: methodResults,
            summary,
            fallback: expected.fallback
        };
    }

    const expectedByName = new Map(expected.fields.map(explicitReferenceField).map(field => [fieldIdentity(field), field]));
    const names = new Set([...expectedByName.keys(), ...dataByName.keys()]);

    for (const identity of [...names].sort())
    {
        const exp = expectedByName.get(identity) || null;
        const act = dataByName.get(identity) || null;
        const name = (exp || act).name;

        if (exp && !act)
        {
            const undecorated = undecoratedByName.get(identity);
            if (undecorated)
            {
                results.push({
                    name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                    notes: ["missing-type-decorator: field present but has no @type decorator"],
                    expected: exportExpected(exp),
                    actual: { type: null, io: null, default: null, line: undecorated.line }
                });
                continue;
            }
            results.push({
                name, verdict: "missing-in-file", severity: "error", symbol: "cross",
                notes: [`schema expects @type.${exp.kind}${exp.typeArg ? `("${exp.typeArg}")` : ""} ${name}${exp.member ? ` (${exp.member})` : ""} [${exp.flags.join(", ")}]`],
                expected: exportExpected(exp),
                actual: null
            });
            continue;
        }

        if (!exp && act)
        {
            results.push(makeExtraResult(act, allowExtra, strict));
            continue;
        }

        // Both present.
        const notes = [...(exp.notes || [])];
        let verdict = "match";
        let severity = "ok";

        if (act.kinds.length > 1)
        {
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: [`multiple-type-decorators: [${act.kinds.map(k => `@type.${k}`).join(", ")}]`],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }
        if (act.kind && !KNOWN_TYPE_KINDS.has(act.kind))
        {
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: [`unknown-type-kind: @type.${act.kind}`],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }
        if (!act.kind)
        {
            // Decorated with @io only, no @type.
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: ["missing-type-decorator: field has @io but no @type"],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }

        const compat = kindsCompatible(exp, act.kind);
        if (!compat.match)
        {
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: [`schema expects @type.${exp.kind}, file has @type.${act.kind}`],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }
        if (compat.info) notes.push(compat.info);

        if ((exp.binary === true) !== (act.binary === true))
        {
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: [`binary block differs: schema ${exp.binary === true} vs file ${act.binary === true}`],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }

        const expectedRuntimeOnly = exp.type?.runtimeOnly === true;
        const actualRuntimeOnly = act.type?.runtimeOnly === true;
        if (expectedRuntimeOnly !== actualRuntimeOnly)
        {
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: [`runtime-only reference differs: schema ${expectedRuntimeOnly} vs file ${actualRuntimeOnly}`],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }

        // typeArg comparison (rootRef/struct/rawStruct/list item). Carbon's generated
        // "<Item>Structure" wrappers are the same runtime item type.
        if (exp.typeArg && act.typeArg
            && JSON.stringify(normalizedTypeArg(exp.typeArg, ["list", "array", "map", "set"].includes(exp.kind)))
                !== JSON.stringify(normalizedTypeArg(act.typeArg, ["list", "array", "map", "set"].includes(act.kind))))
        {
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: [`item/ref type differs: schema ${JSON.stringify(exp.typeArg)} vs file ${JSON.stringify(act.typeArg)}`],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }
        if (exp.typeArg && !act.typeArg)
        {
            if (exp.structure || expectedRuntimeOnly)
            {
                results.push({
                    name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                    notes: [exp.structure ? "native structure collection item type missing in file"
                        : "runtime-only reference class missing in file"],
                    expected: exportExpected(exp),
                    actual: exportActual(act)
                });
                continue;
            }
            notes.push(`item/ref type "${exp.typeArg}" unspecified in file`);
        }

        // A structList's layout lives on its record class (meta.struct), not on the declaration.
        if (exp.kind !== "structList"
            && JSON.stringify(normalizedStructure(exp.structure || null)) !== JSON.stringify(normalizedStructure(act.structure || null)))
        {
            results.push({
                name, verdict: "type-mismatch", severity: "error", symbol: "cross",
                notes: [!act.structure ? "native structure layout missing in file"
                    : !exp.structure ? "native structure layout is not declared by schema"
                        : "native structure layout differs (name, stride, members, offsets or types)"],
                expected: exportExpected(exp),
                actual: exportActual(act)
            });
            continue;
        }

        // enum meta.
        if (exp.enumType && !act.enumArg)
        {
            notes.push(`expected @type.enum("${exp.enumRegisteredName || exp.enumType}")`);
        }
        else if (exp.enumType && act.enumArg && exp.enumType !== act.enumArg && exp.enumRegisteredName !== act.enumArg)
        {
            notes.push(`enum type differs: schema "${exp.enumType}" vs file "${act.enumArg}"`);
        }

        // Edit flags: the exact Be::EDITFLAGS set, compared both ways.
        // A base member whose subclasses expose it differently has no one
        // answer; the disagreement is reported instead of a mismatch.
        let missingIo = false;
        const missingFlags = exp.editFlags.filter(flag => !act.editFlags.includes(flag));
        const extraFlags = act.editFlags.filter(flag => !exp.editFlags.includes(flag));
        if (exp.editFlagConflict)
        {
            const views = exp.editFlagConflict
                .map(item => `${item.exposers.join(", ")} [${item.editFlags.join(", ")}]`)
                .join("; ");
            notes.push(`subclass exposures disagree on edit flags: ${views}`);
        }
        else if (missingFlags.length || extraFlags.length)
        {
            missingIo = true;
            // A property's flags come from its accessors and `persisted`, not flag decorators.
            const wanted = renderExposureRow(exp) || "none";
            const had = act.propertyDeclared
                ? `@be.${act.persisted ? "mapPropertyPersisted" : act.set ? "mapProperty" : "mapPropertyReadOnly"}() with ${act.set ? "getter and setter" : "getter only"}`
                : act.editFlags.length ? `@be.mapAttribute(${renderFlagExpression(act.editFlags)})` : "none";
            const parts = [];
            if (missingFlags.length) parts.push(`missing ${missingFlags.join(", ")}`);
            if (extraFlags.length) parts.push(`extra ${extraFlags.join(", ")}`);
            notes.push(`edit-flags differ (${parts.join("; ")}): schema flags [${exp.flags.join(", ")}] expect ${wanted}; file has ${had}`);
        }

        // default.
        let wrongDefault = false;
        let info = false;
        const schemaHasConcreteDefault = exp.default.determinate && exp.default.source !== "canonical";
        if (exp.role === "property")
        {
            // A live getter has no stored field initializer to compare.
        }
        else if (!act.default.determinate)
        {
            info = true;
            notes.push("file default indeterminate (not compared)");
        }
        else if (schemaHasConcreteDefault)
        {
            if (!defaultsEqual(exp.default.value, act.default.value))
            {
                wrongDefault = true;
                notes.push(`wrong-default: schema ${formatValue(exp.default.value)} vs file ${formatValue(act.default.value)}`);
            }
        }
        else if (exp.default.determinate && !defaultsEqual(exp.default.value, act.default.value))
        {
            // Schema gave no concrete default; the file diverges from the canonical type default.
            info = true;
            notes.push(`schema default unspecified; file ${formatValue(act.default.value)} differs from canonical ${formatValue(exp.default.value)}`);
        }
        // Member-path / other derivation notes are informational, not drift.
        if ((exp.notes || []).some(note => note.includes("unresolved member path"))) info = true;

        // Resolve severity/symbol.
        if (missingIo)
        {
            severity = strictIo ? "error" : "warning";
        }
        if (wrongDefault)
        {
            severity = (strictDefaults ? "error" : (severity === "error" ? "error" : "warning"));
        }
        if (severity === "ok" && info) severity = "info";

        const symbol = severity === "error" ? "cross" : severity === "warning" ? "warn" : severity === "info" ? "info" : "ok";
        verdict = "match";

        results.push({
            name, verdict, severity, symbol,
            missingIo, wrongDefault, info,
            notes,
            expected: exportExpected(exp),
            actual: exportActual(act)
        });
    }

    const methodResults = compareStructure(results, expected, parsed, options);
    const summary = summarize([...results, ...methodResults]);
    return {
        class: meta.className || parsed.className || null,
        family: meta.family || null,
        shapeHash: meta.shapeHash || null,
        fields: results,
        methods: methodResults,
        summary,
        fallback: null
    };
}

/**
 * Method comparison plus the Carbon structure checks a caller supplies:
 * `options.lineage` (deriveCarbonLineage) adds class-level "lineage" results
 * to `results`; `options.overloadSets` (deriveOverloadSets) adds "overload"
 * results and credits `Name__Discriminator` methods to their Carbon name.
 * Maintained files report these as warnings unless `options.reportOnly` is false.
 * @returns {object[]} Method results.
 */
function compareStructure(results, expected, parsed, options)
{
    const reportOnly = options.reportOnly ?? !parsed.generated;
    if (options.lineage)
    {
        results.push(...compareLineage(options.lineage, parsed, {
            reportOnly, jsChain: options.jsChain, resolveDoc: options.resolveDoc, aliases: options.aliases
        }));
    }
    const overloads = options.overloadSets
        ? compareOverloads(options.overloadSets, parsed.methods || [], { reportOnly, nativeNames: options.nativeNames })
        : { results: [], credited: new Set() };
    return [ ...compareMethods(expected.methods || [], parsed.methods || [], overloads.credited), ...overloads.results ];
}

function compareMethods(expectedMethods, parsedMethods, credited = new Set())
{
    const results = [];
    const used = new Set();

    for (const expected of expectedMethods)
    {
        const actual = parsedMethods.find(method =>
            !used.has(method) &&
            (
                method.name === expected.name ||
                method.carbonOriginalNames.includes(expected.name)
            )
        ) || null;

        if (!actual)
        {
            const variants = parsedMethods.filter(method => method.name.replace(/^_/, "").startsWith(`${expected.name}__`)).map(method => method.name);
            results.push({
                name: expected.name,
                verdict: "missing-method",
                severity: "error",
                symbol: "cross",
                notes: [`schema exposes ${expected.name}${expected.target && expected.target !== expected.name ? ` -> ${expected.target}` : ""}`,
                    ...(variants.length ? [ `overload variants ${variants.join(", ")} exist; the exposed bare name is still required, as the overload router` ] : [])],
                expected: exportExpectedMethod(expected),
                actual: null
            });
            continue;
        }
        used.add(actual);

        const notes = [];
        const expectsRename = Boolean(expected.target && expected.target !== expected.name);
        const hasExpectedCarbon = expectsRename
            ? actual.carbonNames.includes("renamed") && actual.carbonOriginalNames.includes(expected.name)
            : actual.carbonNames.includes("method");

        if (!actual.hasCarbon || !hasExpectedCarbon)
        {
            notes.push(expectsRename
                ? `expected @meta.renamed("${expected.name}")`
                : "expected a mapMethod exposure row");
        }
        if (actual.implStatusNames.length === 0)
        {
            notes.push("expected exactly one implementation-status decorator");
        }
        else if (actual.implStatusNames.length > 1)
        {
            notes.push(`multiple implementation-status decorators: ${actual.implStatusNames.map(name => `@meta.${name}`).join(", ")}`);
        }
        else if (
            (actual.implStatusNames[0] === "adapted" || actual.implStatusNames[0] === "custom") &&
            !actual.hasReason
        )
        {
            notes.push(`@meta.${actual.implStatusNames[0]} requires an explanation in the method JSDoc (Adapted: or Custom:)`);
        }

        const severity = notes.length ? "error" : "ok";
        results.push({
            name: expected.name,
            verdict: notes.length
                ? (!actual.hasCarbon || !hasExpectedCarbon ? "existing-unexposed-method" : "method-metadata")
                : "method-match",
            severity,
            symbol: severity === "error" ? "cross" : "ok",
            notes,
            expected: exportExpectedMethod(expected),
            actual: exportActualMethod(actual)
        });
    }

    for (const method of parsedMethods)
    {
        if (used.has(method) || !method.hasCarbon || credited.has(method.name)) continue;
        results.push({
            name: method.name,
            verdict: "additional-carbon-method",
            severity: "info",
            symbol: "info",
            notes: [`Carbon-decorated runtime method is outside this Blue schema (line ${method.line})`],
            expected: null,
            actual: exportActualMethod(method)
        });
    }

    return results;
}

function makeExtraResult(field, allowExtra, strict)
{
    const severity = allowExtra && !strict ? "warning" : "error";
    return {
        name: field.name,
        verdict: "extra-in-file",
        severity,
        symbol: severity === "error" ? "cross" : "warn",
        notes: [`field not in schema (line ${field.line})`],
        expected: null,
        actual: exportActual(field)
    };
}

function addClassPolicyResults(results, meta, parsed, options = {})
{
    const allowSourceProven = options.sourceProven === undefined ? !parsed.generated : Boolean(options.sourceProven);

    // The base class is compared with Carbon's base list in compareLineage.
    void allowSourceProven;
}

function exportExpected(exp)
{
    return {
        name: exp.name,
        key: exp.key || exp.name,
        role: exp.role || "member",
        ...(exp.index === undefined ? {} : { index: exp.index }),
        getter: exp.getter || null,
        setter: exp.setter || null,
        getterReturnType: exp.getterReturnType || null,
        setterParameterType: exp.setterParameterType || null,
        type: exp.type || exp.kind,
        typeArg: exp.typeArg,
        ...(exp.binary ? { binary: true } : {}),
        ...(exp.structure ? { structure: exp.structure } : {}),
        enumType: exp.enumType,
        io: exp.io,
        notify: exp.notify,
        default: exp.default.determinate ? exp.default.value : null,
        defaultDeterminate: exp.default.determinate,
        member: exp.member,
        cppType: exp.cppType,
        flags: exp.flags
    };
}

function exportActual(field)
{
    return {
        name: field.name,
        key: field.key || field.name,
        role: field.role || "member",
        ...(field.index === undefined ? {} : { index: field.index }),
        type: field.type || field.kind,
        typeArg: field.typeArg,
        ...(field.binary ? { binary: true } : {}),
        ...(field.structure ? { structure: field.structure } : {}),
        enumArg: field.enumArg,
        io: field.ioNames.length ? field.ioNames.join("+") : null,
        notify: field.notify,
        default: field.default.determinate ? field.default.value : null,
        defaultDeterminate: field.default.determinate,
        line: field.line
    };
}

function exportExpectedMethod(method)
{
    return {
        blueName: method.name,
        target: method.target || null,
        macro: method.macro || null,
        declaredOn: method.declaredOn || null,
        interface: method.interface || null,
        static: method.static ?? null,
        virtual: method.virtual ?? null,
        pureVirtual: method.pureVirtual ?? null,
        returnType: method.returnType || null,
        parameters: method.parameters || []
    };
}

function exportActualMethod(method)
{
    return {
        name: method.name,
        carbon: method.carbonNames,
        carbonOriginalNames: method.carbonOriginalNames,
        implementation: method.implStatusNames,
        hasReason: method.hasReason,
        line: method.line
    };
}

function summarize(results)
{
    const summary = {
        match: 0,
        typeMismatch: 0,
        missingInFile: 0,
        extraInFile: 0,
        missingIoFlag: 0,
        wrongDefault: 0,
        classPolicy: 0,
        methodMatch: 0,
        missingMethod: 0,
        existingUnexposedMethod: 0,
        methodMetadata: 0,
        additionalCarbonMethod: 0,
        lineage: 0,
        overload: 0,
        info: 0,
        drift: false
    };
    for (const result of results)
    {
        if (result.verdict === "type-mismatch") summary.typeMismatch++;
        else if (result.verdict === "missing-in-file") summary.missingInFile++;
        else if (result.verdict === "extra-in-file") summary.extraInFile++;
        else if (result.verdict === "class-policy") summary.classPolicy++;
        else if (result.verdict === "method-match") summary.methodMatch++;
        else if (result.verdict === "missing-method") summary.missingMethod++;
        else if (result.verdict === "existing-unexposed-method") summary.existingUnexposedMethod++;
        else if (result.verdict === "method-metadata") summary.methodMetadata++;
        else if (result.verdict === "lineage") summary.lineage++;
        else if (result.verdict === "overload") summary.overload++;
        else if (result.verdict === "additional-carbon-method")
        {
            summary.additionalCarbonMethod++;
            summary.info++;
        }
        else if (result.verdict === "match")
        {
            if (result.missingIo) summary.missingIoFlag++;
            if (result.wrongDefault) summary.wrongDefault++;
            if (result.info) summary.info++;
            if (!result.missingIo && !result.wrongDefault && !result.info) summary.match++;
        }
        if (result.severity === "error") summary.drift = true;
    }
    return summary;
}

function formatValue(value)
{
    if (Array.isArray(value)) return `[${value.join(",")}]`;
    if (value && typeof value === "object" && value.__container) return `new ${value.__container === "map" ? "Map" : "Set"}()`;
    if (value && typeof value === "object" && value.__factory) return `new ${value.__factory}()`;
    return JSON.stringify(value);
}

// ---------------------------------------------------------------------------
// Report rendering
// ---------------------------------------------------------------------------

const SYMBOLS = {
    ascii: { ok: "OK", warn: "!!", cross: "XX", info: "~~" },
    unicode: { ok: "✔", warn: "⚠", cross: "✖", info: "~" }
};

/**
 * Renders a class-check result as either stable JSON or the human diagnostic
 * form.
 */
export function renderReport(result, options = {})
{
    if (options.json)
    {
        return JSON.stringify(buildJsonReport(result), null, 2);
    }
    return renderHumanReport(result, options);
}

/**
 * Projects a class-check result into the versioned machine-readable report
 * contract.
 */
export function buildJsonReport(result)
{
    return {
        tool: "carbon-class",
        mode: "check",
        schemaVersion: 1,
        class: result.class,
        family: result.family,
        schemaPath: result.schemaPath || null,
        filePath: result.filePath || null,
        shapeHash: result.shapeHash || null,
        fields: result.fields.map(field => ({
            name: field.name,
            verdict: field.verdict,
            // Lineage and overload results say which check found them.
            ...(field.kind ? { kind: field.kind } : {}),
            severity: field.severity,
            expected: field.expected,
            actual: field.actual,
            notes: field.notes || []
        })),
        methods: (result.methods || []).map(method => ({
            name: method.name,
            verdict: method.verdict,
            // Lineage and overload results say which check found them.
            ...(method.kind ? { kind: method.kind } : {}),
            severity: method.severity,
            expected: method.expected,
            actual: method.actual,
            notes: method.notes || []
        })),
        summary: result.summary,
        fallback: result.fallback || null
    };
}

function renderHumanReport(result, options = {})
{
    const sym = options.ascii ? SYMBOLS.ascii : SYMBOLS.unicode;
    const lines = [];
    lines.push(`carbon-class check ${result.class}`);
    if (result.schemaPath)
    {
        lines.push(`  schema: ${result.schemaPath}${result.family ? ` (family ${result.family})` : ""}${result.shapeHash ? ` shapeHash ${shortHash(result.shapeHash)}` : ""}`);
    }
    if (result.filePath)
    {
        lines.push(`  file:   ${result.filePath}`);
    }
    lines.push("");

    if (result.fallback)
    {
        lines.push(`  ${sym.warn} schema carries no field detail — field-level check skipped; recorded shapeHash ${result.shapeHash ? shortHash(result.shapeHash) : "n/a"} (re-run when schema is enriched)`);
        if (result.fields.length)
        {
            lines.push("");
            for (const field of result.fields)
            {
                lines.push(renderFieldLine(field, sym));
            }
        }
        if ((result.methods || []).length)
        {
            lines.push("");
            for (const method of result.methods)
            {
                lines.push(renderMethodLine(method, sym));
            }
        }
        lines.push("");
        lines.push(`  summary: ${summaryLine(result.summary)}`);
        lines.push(`  result: ${result.summary.drift ? "DRIFT" : "OK (fallback)"}`);
        return lines.join("\n");
    }

    for (const field of result.fields)
    {
        lines.push(renderFieldLine(field, sym));
    }
    if (result.fields.length && (result.methods || []).length) lines.push("");
    for (const method of result.methods || [])
    {
        lines.push(renderMethodLine(method, sym));
    }
    lines.push("");
    lines.push(`  summary: ${summaryLine(result.summary)}`);
    lines.push(`  result: ${result.summary.drift ? "DRIFT" : "OK"}`);
    return lines.join("\n");
}

function renderFieldLine(field, sym)
{
    const symbol = sym[field.symbol] || sym.info;
    const namePad = field.name.padEnd(14);
    const detail = renderFieldDetail(field);
    return `  ${symbol} ${namePad} ${detail}`;
}

function renderMethodLine(method, sym)
{
    const symbol = sym[method.symbol] || sym.info;
    const namePad = `${method.name}()`.padEnd(14);
    if (method.verdict === "method-match")
    {
        const status = method.actual?.implementation?.[0] || "unknown";
        return `  ${symbol} ${namePad} carbon method  impl:${status}`;
    }
    return `  ${symbol} ${namePad} ${method.verdict}${method.kind ? `/${method.kind}` : ""}: ${(method.notes || []).join("; ")}`;
}

function renderFieldDetail(field)
{
    if (field.verdict === "match" && field.expected)
    {
        const parts = [`type.${field.expected.type}`];
        if (field.expected.io) parts.push(`io:${field.expected.io}`);
        if (field.expected.defaultDeterminate) parts.push(`default ${formatValue(field.expected.default)}`);
        const base = parts.join("  ");
        return field.notes && field.notes.length ? `${base}  - ${field.notes.join("; ")}` : base;
    }
    return `${field.verdict}${field.kind ? `/${field.kind}` : ""}: ${(field.notes || []).join("; ")}`;
}

function summaryLine(summary)
{
    return [
        `${summary.match} match`,
        `${summary.typeMismatch} type-mismatch`,
        `${summary.missingInFile} missing-in-file`,
        `${summary.extraInFile} extra-in-file`,
        `${summary.missingIoFlag} edit-flag mismatch`,
        `${summary.wrongDefault} wrong-default`,
        `${summary.classPolicy} class-policy`,
        `${summary.methodMatch} method-match`,
        `${summary.missingMethod} missing-method`,
        `${summary.existingUnexposedMethod} existing-unexposed-method`,
        `${summary.methodMetadata} method-metadata`,
        `${summary.additionalCarbonMethod} additional-carbon-method`,
        `${summary.info} info`
    ].join(", ");
}

function shortHash(hash)
{
    const value = String(hash).replace(/^sha256:/, "");
    return `${value.slice(0, 8)}...`;
}

// ---------------------------------------------------------------------------
// Class emission
// ---------------------------------------------------------------------------

// Math kinds render as runtime factory calls and use Float32Array in TypeScript.
// `color` reuses the vec4 factory/type. Project rule: vector/matrix/quaternion/color
// values use @carbonenginejs/runtime, never raw arrays or shared mutable constants.
const MATH_EMIT = {
    vec2: { ns: "vec2", type: "Float32Array" },
    vec3: { ns: "vec3", type: "Float32Array" },
    vec4: { ns: "vec4", type: "Float32Array" },
    color: { ns: "vec4", type: "Float32Array" },
    quat: { ns: "quat", type: "Float32Array" },
    mat3: { ns: "mat3", type: "Float32Array" },
    mat4: { ns: "mat4", type: "Float32Array" }
};

function arraysEqualNums(a, b)
{
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

// Whether a field's default renders as color.createLinear() (see
// renderLiteral), which needs the color namespace imported.
function emitsCreateLinear(field)
{
    const value = field.default?.determinate ? field.default.value : null;
    if (field.kind === "color") return arraysEqualNums(value, [0, 0, 0, 1]);
    if (field.kind === "array" && field.typeArg === "color" && Array.isArray(value))
    {
        return value.some(item => arraysEqualNums(item, [0, 0, 0, 1]));
    }
    return false;
}

function defaultBaseImportFor(baseClass, isJs)
{
    return `./${baseClass}${isJs ? ".js" : ""}`;
}

// Carbon blue/blueexposure classes the runtime publishes from its Blue layer
// (runtime src/blue/blue/index.js). Everything else defaults to a sibling file.
const RUNTIME_BLUE_EXPORTS = new Set([
    "IRoot", "IInitialize", "INotify", "IList", "IListNotify", "ICustomPersist", "ICopier", "ICopierCustomAssignment",
    "IBlueClasses", "IBlueDynamicResourceConstructor", "IBlueEventListener", "IBlueEvents", "IBlueMultiPlacementObserver",
    "IBlueOS", "IBlueObjectBuilder", "IBlueObjectMetadata", "IBlueObjectProxy", "IBluePaths", "IBluePlacementObserver",
    "IBlueResFileSystem", "IBlueResMan", "IBlueResManNotifications", "ICatchupTicks", "ICurveSetDriver", "IRootReader",
    "IRootReaderBase", "IRootWriter", "ISimTimeRebaseNotify", "ITriColorFunction", "ITriCurveLength", "ITriFunction",
    "ITriObserverLocal", "ITriQuaternionFunction", "ITriScalarFunction", "ITriVectorFunction", "IUnloadable", "IVariableTicker"
]);

/**
 * The module a referenced Carbon class is imported from. `options.importFor(name)`
 * decides when given (null: not importable); otherwise Blue-layer classes come
 * from `@carbonenginejs/runtime/blue` and the rest from a sibling file.
 */
function importPathFor(name, options, isJs)
{
    if (typeof options.importFor === "function") return options.importFor(name);
    if (RUNTIME_BLUE_EXPORTS.has(name)) return "@carbonenginejs/runtime/blue";
    return defaultBaseImportFor(name, isJs);
}

/**
 * Carbon's base list and exposure table as decorator lines and imports.
 * `extends` is the base that carries state; the rest are `@be.inherit`;
 * every exposed class gets `@be.define` and one `@be.mapInterface(...)` per
 * MAP_INTERFACE row; the chain is `@be.exposureChainTo`. A class Carbon cannot place (unimportable name) is named in a
 * review comment instead of being dropped silently.
 */
function renderCarbonLineage(lineage, className, options, isJs)
{
    const imports = new Map();
    const review = [ ...lineage.notes ];
    const take = name =>
    {
        if (!name || name === className) return null;
        if (imports.has(name)) return imports.get(name) ? name : null;
        const from = importPathFor(name, options, isJs);
        imports.set(name, from);
        if (!from) review.push(`${name} has no module to import from; add it by hand.`);
        return from ? name : null;
    };
    const baseClass = take(lineage.extends);
    const inherit = lineage.inherit.map(take).filter(Boolean);
    // A class Carbon derives from IRoot directly inherits it too (BLUE_CLASS), though it also extends it.
    if ((lineage.bases || []).some(base => base.name === "IRoot") && !inherit.includes("IRoot") && take("IRoot")) inherit.unshift("IRoot");
    // IRoot and the class itself come with `be.define`; every other row is written.
    const interfaces = lineage.exposed ? lineage.interfaces.filter(name => name !== "IRoot").map(take).filter(Boolean) : [];
    const chainTo = lineage.exposed ? take(lineage.chainTo) : null;
    const decorators = [];
    if (inherit.length) decorators.push(`@be.inherit(${inherit.join(", ")})`);
    // Carbon's EXPOSURE_BEGIN (`be.define`) adds IRoot and the class itself; every other MAP_INTERFACE row is written.
    for (const name of interfaces) decorators.push(`@be.mapInterface(${name})`);
    if (chainTo) decorators.push(`@be.exposureChainTo(${chainTo})`);
    return { baseClass, exposed: Boolean(lineage.exposed), imports: [ ...imports ].filter(([ , from ]) => from), decorators, review };
}

/**
 * Render a source-shaped class file from derived expected fields.
 * options: { js, doc, sourceRefs }
 */
export function renderClassFile(expected, options = {})
{
    const meta = expected.meta || {};
    const doc = options.doc || {};
    const isJs = Boolean(options.js);
    const className = meta.className;
    const family = meta.family || doc.family || "unknown";
    const purpose = normalizeSchemaClassPurpose(doc.purpose);
    const lineage = options.lineage || deriveCarbonLineage(doc, { resolveDoc: options.resolveDoc });
    const carbonLineage = renderCarbonLineage(lineage, className, options, isJs);
    const baseClass = carbonLineage.baseClass;
    const fields = (expected.fields || []).map(explicitReferenceField);
    const methods = expected.methods || [];


    // Enums routed to a shared runtime subpath are imported and
    // aliased as class statics rather than inlined, so a single source owns the
    // vocabulary. Map: enumName -> { import: <exportName>, from: <subpath> }.
    const enumImportMap = options.enumImportMap || {};
    const ownedEnumNames = new Set((meta.ownedEnums || []).map(entry => entry.name));
    const importedEnumNames = [];
    const seenImportedEnum = new Set();
    for (const field of fields)
    {
        const enumName = field.enumType;
        if (!enumName || ownedEnumNames.has(enumName) || seenImportedEnum.has(enumName)) continue;
        if (Object.prototype.hasOwnProperty.call(enumImportMap, enumName))
        {
            seenImportedEnum.add(enumName);
            importedEnumNames.push(enumName);
        }
    }


    // Math fields use runtime factories and built-in Float32Array types.
    const mathNs = new Set();
    const factoryTypes = new Set();
    for (const field of fields)
    {
        const emit = MATH_EMIT[field.kind] || (field.kind === "array" ? MATH_EMIT[field.typeArg] : null);
        if (emit) mathNs.add(emit.ns);
        if (emitsCreateLinear(field)) mathNs.add("color");
        if (field.default?.value?.__factory) factoryTypes.add(field.default.value.__factory);
    }

    const lines = [];
    const headerRef = resolveSourceHeader(doc);
    if (headerRef)
    {
        lines.push(carbonPortLine(headerRef));
        lines.push(`//   ${headerRef}`);
    }
    lines.push(`// Generated by format-carbon carbon-class --emit. Verify against ${family}/${className}.json.`);
    // The schema import names only the namespaces the class uses; filled in once the body is written.
    const schemaImport = lines.push("") - 1;
    // Carbon's bases and mapped interfaces, one import line per module.
    const lineageModules = new Map();
    for (const [ name, from ] of carbonLineage.imports)
    {
        if (!lineageModules.has(from)) lineageModules.set(from, []);
        lineageModules.get(from).push(name);
    }
    for (const [ from, names ] of lineageModules) lines.push(`import { ${names.join(", ")} } from "${from}";`);
    const lineageImported = new Set(carbonLineage.imports.map(([ name ]) => name));
    for (const factoryType of [...factoryTypes].sort())
    {
        if (lineageImported.has(factoryType)) continue;
        lines.push(`import { ${factoryType} } from "./${factoryType}${isJs ? ".js" : ""}";`);
    }
    for (const ns of [...mathNs].sort())
    {
        lines.push(`import { ${ns} } from "@carbonenginejs/runtime/math/${ns}";`);
    }
    if (importedEnumNames.length)
    {
        const bySource = new Map();
        for (const enumName of importedEnumNames)
        {
            const { import: exportName, from } = enumImportMap[enumName];
            if (!bySource.has(from)) bySource.set(from, new Set());
            bySource.get(from).add(exportName);
        }
        for (const from of [...bySource.keys()].sort())
        {
            const names = [...bySource.get(from)].sort().join(", ");
            lines.push(`import { ${names} } from "${from}";`);
        }
    }
    // A class-scope struct is documented as Owner.Inner, which is not a legal
    // JavaScript identifier. Owner and inner name concatenate into one, because
    // a bare inner name is not unique across the corpus - fifteen inner names
    // are claimed by several owners and thirteen collide with a top-level class.
    const jsClassName = toJsClassIdentity(className);

    lines.push("");
    for (const note of carbonLineage.review) lines.push(`// Review: ${note}`);
    lines.push(purpose
        ? `/** ${purpose} */`
        : `/** ${jsClassName} (${family}) - generated${meta.shapeHash ? ` from schema shapeHash ${shortHash(meta.shapeHash)}` : ""}. */`);
    // A Carbon class registers by its name; a struct whose Carbon name is no JS identifier
    // (Owner.Inner) names it as the donor it replicates.
    // Exposed classes register as `@be.define`, unexposed Carbon classes as `@meta.carbon`; a nested type registers
    // under Carbon's qualified name (`Owner::Inner`) while its JS class is the joined identifier.
    lines.push(carbonLineage.exposed
        ? `@be.define("${className}")`
        : `@meta.carbon("${className.split(".").join("::")}")`);
    for (const decorator of carbonLineage.decorators) lines.push(decorator);
    for (const row of renderInheritedRows(meta.inheritedRows)) lines.push(row);
    lines.push(`export class ${jsClassName}${baseClass ? ` extends ${baseClass}` : ""}`);
    lines.push("{");
    lines.push("");

    fields.forEach((field, index) =>
    {
        if (index > 0) lines.push("");
        lines.push(`  /** ${field.member || field.name} (${field.cppType || field.kind}${field.enumType ? ` - enum ${field.enumType}` : ""})${field.flags.length ? ` [${field.flags.join(", ")}]` : ""} */`);
        // Carbon's row, flags exactly as written; a property's flags come from its macro.
        const exposureRow = renderExposureRow(field);
        if (exposureRow) lines.push(`  ${exposureRow}`);
        if (field.binary) lines.push("  @type.binary");
        lines.push(`  @type.${renderTypeDecorator(field)}`);
        if (field.enumType) lines.push(`  @type.enum("${field.enumRegisteredName || field.enumType}")`);
        if (field.role !== "property")
        {
            lines.push(`  ${renderFieldDecl(field, isJs)}`);
            return;
        }

        // A generated live property is an explicit porting obligation. A
        // direct backing assignment would silently drop the native setter.
        const accessors = [];
        if (field.getter) accessors.push({ kind: "get", target: field.getter });
        if (field.setter) accessors.push({ kind: "set", target: field.setter });
        if (!accessors.length) accessors.push({ kind: "get", target: field.name });
        accessors.forEach((accessor, accessorIndex) =>
        {
            if (accessorIndex)
            {
                // The declaration is on the getter; the setter carries only its status.
                lines.push("");
                lines.push(`  /** Carbon property setter ${accessor.target}. */`);
            }
            lines.push("  @meta.notImplemented");
            const parameter = accessor.kind === "set" ? (isJs ? "value" : "value: unknown") : "";
            const annotation = !isJs && accessor.kind === "get" ? ": unknown" : "";
            lines.push(`  ${accessor.kind} ${fieldPropertyName(field.key || field.name)}(${parameter})${annotation}`);
            lines.push("  {");
            lines.push(`    throw new Error("${className}.${accessor.target} is not implemented in CarbonEngineJS.");`);
            lines.push("  }");
        });
    });

    if (fields.length && methods.length) lines.push("");

    methods.forEach((method, index) =>
    {
        if (index > 0) lines.push("");
        lines.push(`  ${renderMethodComment(method)}`);
        if (METHOD_ROW[method.macro]) lines.push(`  ${renderMethodRow(method)}`);
        if (method.target && method.target !== method.name) lines.push(`  @meta.renamed("${method.name}")`);
        // Python plumbing has no counterpart here (decorator-upgrade.md § 00): the method answers "not handled" instead of throwing.
        if (isPythonOnlyMethod(method))
        {
            lines.push("  @meta.notSupported");
            lines.push(`  ${renderMethodDecl(method, isJs, "unknown")}`);
            lines.push("  {");
            const fallback = pythonFallbackValue(method);
            if (fallback !== null) lines.push(`    return ${fallback};`);
            lines.push("  }");
            return;
        }
        lines.push("  @meta.notImplemented");
        lines.push(`  ${renderMethodDecl(method, isJs)}`);
        lines.push("  {");
        lines.push(`    throw new Error("${className}.${method.name} is not implemented in CarbonEngineJS.");`);
        lines.push("  }");
    });

    const ownedEnums = Array.isArray(meta.ownedEnums) ? meta.ownedEnums : [];
    ownedEnums.forEach((entry, index) =>
    {
        if (fields.length || methods.length || index > 0) lines.push("");
        lines.push(`  static ${entry.name} = Object.freeze({`);
        for (const member of entry.values || [])
        {
            lines.push(`    ${member.name}: ${renderEnumValue(member.value)},`);
        }
        lines.push("  });");
    });

    // Shared enums the fields reference without owning: stamped as class
    // statics so @type.enum("X") always resolves via `Constructor[X]`.
    // Import-routed enums are excluded here and aliased from the import below.
    //
    // KNOWN DEFECT: this inlines a SECOND frozen object for a vocabulary the
    // class does not own - the same one renderEnums() writes into the family's
    // enums.js. That is what minted the 85 duplicate enum identities collapsed
    // out of the Trinity layer on 2026-08-10
    // and a regen over that tree will mint them again.
    //
    // The fix is the import route below, which already emits the correct
    // `static X = <imported>` alias - it just has no default: enumImportMap is
    // caller-supplied and no caller supplies one. Deriving it needs the enum
    // catalog to record which module owns each unowned vocabulary, which it
    // does not; enumCatalogIdentity() carries an owner CLASS or nothing.
    //
    // Until then the backstop is consumer-side: the runtime Trinity layer's
    // enum-statics.test.js fails on any two distinct objects with equal
    // members, so a regen that reintroduces duplicates cannot pass silently.
    const referencedEnums = (Array.isArray(meta.referencedEnums) ? meta.referencedEnums : [])
        .filter(entry => !seenImportedEnum.has(entry.name));
    referencedEnums.forEach((entry, index) =>
    {
        if (fields.length || methods.length || ownedEnums.length || index > 0) lines.push("");
        lines.push(`  static ${entry.name} = Object.freeze({`);
        for (const member of entry.values || [])
        {
            lines.push(`    ${member.name}: ${renderEnumValue(member.value)},`);
        }
        lines.push("  });");
    });

    // Import-routed enum statics: alias the class-static name (the @type.enum
    // key) to the imported vocabulary object.
    importedEnumNames.forEach((enumName, index) =>
    {
        if (fields.length || methods.length || ownedEnums.length || referencedEnums.length || index > 0) lines.push("");
        lines.push(`  static ${enumName} = ${enumImportMap[enumName].import};`);
    });

    lines.push("");
    lines.push("}");
    lines.push("");
    const used = [ "meta", "type" ].filter(name => lines.some(line => line.trimStart().startsWith(`@${name}.`)));
    lines[schemaImport] = used.length ? `import { ${used.join(", ")} } from "@carbonenginejs/runtime/schema";` : "";
    // The exposure decorators are `be`, a second import from the runtime's #be alias.
    if (lines.some(line => line.trimStart().startsWith("@be."))) lines[schemaImport] = [ 'import { exposure as be } from "#be";', lines[schemaImport] ].join("\n");
    return lines.join("\n");
}

/**
 * A method that only exists for the Python host: a signature that takes or returns a `PyObject`. A typed `py__init__` is a Blue
 * initializer and is emitted like any other method.
 *
 * @param {object} method An expected method record.
 * @returns {boolean} True when the method is Python-only.
 */
function isPythonOnlyMethod(method)
{
    const signature = `${method.returnType || ""} ${(method.parameters || []).map(parameter => parameter.type || parameter.cppType || "").join(" ")}`;
    return /\bPy(?:Type)?Object\b/.test(signature);
}

/** What a Python-only method answers: nothing for void, false for bool, null otherwise. */
function pythonFallbackValue(method)
{
    const type = String(method.returnType || "void").replace(/\bconst\b/g, "").trim();
    if (type === "void" || type === "") return null;
    return type === "bool" ? "false" : "null";
}

function renderMethodComment(method)
{
    const target = method.target && method.target !== method.name ? ` -> ${method.target}` : "";
    const macro = method.macro ? ` (${method.macro})` : "";
    const contract = method.interface ? ` [${method.interface} contract]` : "";
    const parameters = (method.parameters || []).map(parameter =>
        `${parameter.type || parameter.cppType || "unknown"}${parameter.name ? ` ${parameter.name}` : ""}`
    ).join(", ");
    const signature = method.returnType
        ? ` Native signature: ${method.returnType} ${method.target || method.name}(${parameters}).`
        : "";
    return `/** Carbon method ${method.name}${target}${macro}${contract}.${signature} */`;
}

function renderMethodDecl(method, isJs, tsReturnType = "never")
{
    const annotation = isJs ? "" : ": unknown[]";
    const returnType = isJs ? "" : `: ${tsReturnType}`;
    return `${methodPropertyName(method.name)}(...args${annotation})${returnType}`;
}

function renderEnumValue(value)
{
    return typeof value === "number" ? String(value) : JSON.stringify(value);
}

/**
 * Append one schema enum using the existing JavaScript or TypeScript layout.
 * @param {string[]} lines Destination output lines.
 * @param {object} entry Named enum record with ordered member values.
 * @param {boolean} isJs Whether to omit TypeScript declarations.
 * @returns {void}
 */
function appendEnumDeclaration(lines, entry, isJs)
{
    const name = entry.name;
    const members = entry.values;
    if (!isJs)
    {
        lines.push(`export interface ${name}Enum`);
        lines.push("{");
        for (const member of members) lines.push(`  readonly ${member.name}: ${renderEnumValue(member.value)};`);
        lines.push("}");
        lines.push("");
        lines.push(`export type ${name}Value = ${name}Enum[keyof ${name}Enum];`);
        lines.push("");
    }
    lines.push(`export const ${name}${isJs ? "" : `: ${name}Enum`} = Object.freeze({`);
    for (const member of members) lines.push(`  ${member.name}: ${renderEnumValue(member.value)},`);
    lines.push("});");
}

/**
 * Render enum declarations from schema enum entries. TypeScript mode emits a
 * literal-typed `interface XEnum`, a value-union `type XValue`, and a frozen `const X`.
 * JavaScript mode emits only the frozen `const X` value object.
 * Matches the runtime enum convention (see runtime/src/trinity/curves/enums.js).
 */
export function renderEnums(enums, options = {})
{
    // Class-owned enums are emitted by renderClassFile as class statics. This
    // standalone surface is only for genuinely shared/unowned vocabularies.
    const list = (enums || []).filter(entry =>
        entry && entry.name && !entry.ownerClass && Array.isArray(entry.values)
    );
    const seenNames = new Set();
    for (const entry of list)
    {
        if (seenNames.has(entry.name))
        {
            const error = new Error(`cannot emit ambiguous standalone enum ${entry.name}`);
            error.code = "duplicate-enum-export";
            throw error;
        }
        seenNames.add(entry.name);
    }
    const isJs = Boolean(options.js);
    const lines = [];
    if (options.header !== false)
    {
        lines.push("// Generated by format-carbon carbon-class --emit-enums from schema enums.json.");
        lines.push("");
    }
    list.forEach((entry, index) =>
    {
        if (index > 0) lines.push("");
        appendEnumDeclaration(lines, entry, isJs);
    });
    lines.push("");
    return lines.join("\n");
}

/**
 * Refresh source citations on an existing generated JavaScript enum module.
 * Explicit records must cover exactly its exports and retain native qualified
 * names, ownership, relative source paths and positive source line numbers.
 * Only the emitter's complete frozen-object body is accepted; unparsed code,
 * ambiguous names and value drift fail without producing replacement text.
 *
 * This verifies legacy exports, including previously emitted owned enums. It
 * does not authorize new standalone owned enums or change renderEnums policy.
 * The executable body and its line endings are returned byte-for-byte intact.
 * No module is evaluated. TypeScript and maintained source are unsupported.
 * Supplied records are trusted evidence inputs; this does not inspect donors.
 *
 * @param {string} source Existing generated JavaScript text.
 * @param {object[]} enums Exact source-qualified schema records for its exports.
 * @returns {string} The same generated body with refreshed initial citations.
 */
export function refreshEnumProvenance(source, enums)
{
    const fail = message =>
    {
        const error = new Error(message);
        error.code = "enum-provenance-mismatch";
        throw error;
    };
    if (typeof source !== "string" || !Array.isArray(enums) || !enums.length)
        fail("enum provenance requires generated text and explicit enum records");

    const header = /^\/\/ Generated by format-carbon carbon-class --emit-enums from schema enums\.json\.\r?\n(?:\/\/ Source: [^\r\n\u2028\u2029]*\r?\n)*\r?\n/.exec(source);
    if (!header) fail("enum provenance requires the supported generated module header");
    const byName = new Map();
    const identifier = /^[A-Za-z_$][\w$]*$/;
    const qualified = /^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$/;
    // Exported const names are strict module bindings; object member keys are
    // IdentifierNames and may use these words.
    const invalidBindings = new Set([
        "arguments", "await", "break", "case", "catch", "class", "const", "continue",
        "debugger", "default", "delete", "do", "else", "enum", "eval", "export",
        "extends", "false", "finally", "for", "function", "if", "implements", "import",
        "in", "instanceof", "interface", "let", "new", "null", "package", "private",
        "protected", "public", "return", "static", "super", "switch", "this", "throw",
        "true", "try", "typeof", "var", "void", "while", "with", "yield"
    ]);
    for (const entry of enums)
    {
        if (!entry || typeof entry.name !== "string" || !identifier.test(entry.name)
            || invalidBindings.has(entry.name)
            || typeof entry.qualifiedName !== "string" || !qualified.test(entry.qualifiedName)
            || entry.qualifiedName.split("::").at(-1) !== entry.name
            || typeof entry.source !== "string" || !entry.source
            || entry.source.includes("\\") || entry.source.startsWith("/")
            || /[:<>"|?*\x00-\x1f\u2028\u2029]/.test(entry.source)
            || entry.source.split("/").some(part => !part || part === "." || part === "..")
            || !Number.isInteger(entry.line) || entry.line < 1 || !Array.isArray(entry.values))
            fail("enum provenance requires a named, source-qualified schema record with a relative path and line");
        if (byName.has(entry.name)) fail(`ambiguous enum provenance for ${entry.name}`);
        const members = new Set();
        for (const member of entry.values)
        {
            if (!member || typeof member.name !== "string" || !identifier.test(member.name)
                || member.name === "__proto__" || members.has(member.name)
                || !(typeof member.value === "string" || typeof member.value === "number"
                    && Number.isFinite(member.value) && !Object.is(member.value, -0)))
                fail(`unsupported enum member in ${entry.name}`);
            members.add(member.name);
        }
        byName.set(entry.name, entry);
    }

    const body = source.slice(header[0].length);
    const names = Array.from(body.matchAll(/^export const ([A-Za-z_$][\w$]*) = Object\.freeze\(\{/gm), match => match[1]);
    if (names.length !== byName.size || new Set(names).size !== names.length
        || names.some(name => !byName.has(name))) fail("enum provenance records do not match the exact generated export set");
    const expected = [];
    for (const name of names)
    {
        if (expected.length) expected.push("");
        appendEnumDeclaration(expected, byName.get(name), true);
    }
    expected.push("");
    if (body.replace(/\r\n/g, "\n") !== expected.join("\n"))
        fail("enum provenance body differs from complete generated declarations");

    const newline = header[0].includes("\r\n") ? "\r\n" : "\n";
    const citations = ["// Generated by format-carbon carbon-class --emit-enums from schema enums.json."];
    for (const name of names)
    {
        const entry = byName.get(name);
        citations.push(`// Source: ${entry.source}:${entry.line} (${entry.qualifiedName})`);
    }
    return citations.join(newline) + newline + newline + body;
}

/**
 * Refresh reviewed legacy enum modules with definition-site Blue registration.
 * Exact schema records preserve the installed export/value order, including
 * owned legacy exports that ordinary renderEnums deliberately excludes.
 * Registration metadata uses member names, never a second numeric vocabulary.
 * Accepts only complete legacy declarations or this function's canonical output;
 * unknown code or changed declarations fail before replacement text is returned.
 * The caller reviews and installs output; this function never writes files.
 *
 * @param {string} source Existing generated JavaScript module.
 * @param {object[]} enums Exact source-qualified records for every export.
 * @param {object[]} registrations Export/name/definition records; chooser and
 * member entries carry {name, member, description?}, resolved against the enum.
 * @param {object} [options={}] registryImport selects the dependency-free registry leaf.
 * @returns {string} Canonical registered module, preserving its header and newline style.
 */
export function refreshEnumRegistrations(source, enums, registrations, options = {})
{
    const fail = message =>
    {
        const error = new Error(message);
        error.code = "enum-registration-mismatch";
        throw error;
    };
    if (typeof source !== "string" || !Array.isArray(enums)
        || !Array.isArray(registrations) || !registrations.length)
        fail("enum registration refresh requires generated source, exact records and registrations");
    const registryImport = options.registryImport ?? "#enums/CjsBlueEnumRegistry";
    if (typeof registryImport !== "string" || !registryImport || /[\x00-\x1f\u2028\u2029]/.test(registryImport))
        fail("enum registration requires a nonempty registry import");
    const normalized = source.replace(/\r\n/g, "\n");
    const header = /^\/\/ Generated by format-carbon carbon-class --emit-enums from schema enums\.json\.\n(?:\/\/ Source: [^\n\u2028\u2029]*\n)*\n/.exec(normalized);
    if (!header) fail("enum registration requires the supported generated module header");
    const body = normalized.slice(header[0].length);
    const names = Array.from(body.matchAll(/^export const ([A-Za-z_$][\w$]*) = (?:Object\.freeze\()?\{/gm), match => match[1]);
    const byName = new Map(enums.map(entry => [entry?.name, entry]));
    if (names.length !== enums.length || byName.size !== enums.length
        || new Set(names).size !== names.length
        || names.some((name, index) => name !== enums[index]?.name || name === "blueEnums"))
        fail("enum registration records must match the exact installed export set");
    const legacy = [];
    for (const name of names)
    {
        if (legacy.length) legacy.push("");
        appendEnumDeclaration(legacy, byName.get(name), true);
    }
    legacy.push("");
    // Reuse the strict record, native identity and whole-vocabulary validator.
    // Its refreshed citations are not adopted here: this operation preserves
    // the reviewed source header and existing registry provenance independently.
    refreshEnumProvenance(header[0] + legacy.join("\n"), enums);

    const registered = new Map(), registeredNames = new Set();
    const metadataKeys = new Set(["members", "chooser", "exposure", "exposedName"]);
    for (const registration of registrations)
    {
        const { exportName, name, definition = {} } = registration ?? {};
        if (!byName.has(exportName) || registered.has(exportName)
            || typeof name !== "string" || !name || name.trim() !== name || registeredNames.has(name)
            || !definition || Object.getPrototypeOf(definition) !== Object.prototype)
            fail("enum registration requires unique existing exports, names and plain metadata");
        const values = new Map(byName.get(exportName).values.map(member => [member.name, member.value]));
        for (const [key, value] of values)
        {
            if (!key || Number.isFinite(Number(key)) || !Number.isInteger(value)
                || value < -2147483648 || value > 4294967295)
                fail(`registered enum ${exportName} requires integer members`);
        }
        const resolved = {};
        for (const [key, value] of Object.entries(definition))
        {
            if (!metadataKeys.has(key)) fail(`unsupported enum metadata ${key}`);
            if (key === "members" || key === "chooser")
            {
                if (!Array.isArray(value)) fail(`${key} must be an ordered member list`);
                const seenMembers = new Set();
                resolved[key] = value.map(item =>
                {
                    if (!item || typeof item.name !== "string" || !item.name
                        || !values.has(item.member)
                        || Object.keys(item).some(field => !["name", "member", "description"].includes(field))
                        || (item.description !== undefined && typeof item.description !== "string")
                        || (key === "members" && (seenMembers.has(item.name)
                            || values.get(item.name) !== values.get(item.member))))
                        fail(`invalid ${key} reference in ${exportName}`);
                    seenMembers.add(item.name);
                    const member = { name: item.name, value: values.get(item.member) };
                    if (item.description !== undefined) member.description = item.description;
                    return member;
                });
            }
            else if (key === "exposure")
            {
                if (!Number.isInteger(value) || value < 0) fail(`${key} must be a nonnegative integer`);
                resolved[key] = value;
            }
            else
            {
                if (typeof value !== "string") fail(`${key} must be a string`);
                resolved[key] = value;
            }
        }
        registered.set(exportName, { name, definition: resolved });
        registeredNames.add(name);
    }
    const lines = [`import { blueEnums } from ${JSON.stringify(registryImport)};`, ""];
    for (const name of names)
    {
        const declaration = [];
        appendEnumDeclaration(declaration, byName.get(name), true);
        if (registered.has(name))
        {
            declaration[0] = declaration[0].replace("Object.freeze({", "{");
            declaration[declaration.length - 1] = "};";
        }
        for (const line of declaration) lines.push(line);
        lines.push("");
    }
    lines.push("// Reviewed Blue registrations; values and chooser references share the declarations above.");
    // Each registration cites the header that declares its enum, the citation a reader attributes it by. The form
    // without those citations, written before they were added, is still accepted as canonical input.
    const uncited = [ ...lines ];
    for (const name of names)
    {
        const registration = registered.get(name);
        if (!registration) continue;
        const create = `blueEnums.Create(${JSON.stringify(registration.name)}, ${name}, ${JSON.stringify(registration.definition, null, 2)});`;
        lines.push(`// Source: ${byName.get(name).source}`, create);
        uncited.push(create);
    }
    lines.push("");
    uncited.push("");
    const canonical = lines.join("\n");
    if (body.replace(/\n{2,}(?=export const )/g, "\n\n") !== legacy.join("\n") && body !== canonical && body !== uncited.join("\n"))
        fail("enum registration source differs from complete legacy or canonical declarations");
    const result = header[0] + canonical;
    return source.includes("\r\n") ? result.replace(/\n/g, "\r\n") : result;
}


const FLAG_NAMES = new Set([ "NONE", "READ", "WRITE", "READWRITE", "NOTIFY", "HIDDEN", "PERSIST", "RPERSIST", "PERSISTONLY", "FLAGS", "ENUM" ]);
const METHOD_ROW = {
    MAP_METHOD: "mapMethod",
    MAP_METHOD_AND_WRAP: "mapMethodAndWrap",
    MAP_METHOD_AND_WRAP_OPTIONAL_ARGS: "mapMethodAndWrapOptionalArgs",
    MAP_METHOD_AS_METHOD: "mapMethodAsMethod"
};
const PROPERTY_ROW = { MAP_PROPERTY: "mapProperty", MAP_PROPERTY_READONLY: "mapPropertyReadOnly", MAP_PROPERTY_PERSISTED: "mapPropertyPersisted" };

/**
 * One method row: `@be.mapMethod*(name?)`, and for MAP_METHOD_AND_WRAP_OPTIONAL_ARGS Carbon's optional-argument count first,
 * which the runtime requires (BlueExposureMacrosPython.h:140).
 *
 * @param {{macro: string, name?: string, blueName?: string, numOptional?: number}} method The method or row.
 * @param {string} [nameArg] The quoted exposed name, when the row names it.
 * @returns {string} The decorator.
 * @throws {Error} When an optional-args row has no count: its schema predates the scanner recording it.
 */
function renderMethodRow(method, nameArg = "")
{
    const decorator = METHOD_ROW[method.macro];
    if (method.macro !== "MAP_METHOD_AND_WRAP_OPTIONAL_ARGS") return `@be.${decorator}(${nameArg})`;
    if (!Number.isSafeInteger(method.numOptional))
        throw new Error(`${method.blueName || method.name}: MAP_METHOD_AND_WRAP_OPTIONAL_ARGS has no numOptional; rescan with carbon-blue.`);
    return `@be.${decorator}(${method.numOptional}${nameArg ? `, ${nameArg}` : ""})`;
}

/** Carbon's flags as written, as the runtime's `be.` constants: `be.READWRITE | be.PERSIST`. */
function renderFlagExpression(flags)
{
    const names = (flags || []).map(flag => String(flag).toUpperCase()).filter(flag => FLAG_NAMES.has(flag));
    return names.length ? names.map(flag => `be.${flag}`).join(" | ") : "be.NONE";
}

/**
 * The `be.map*` row for one stored or live member, or null when Carbon does not expose it.
 * The exposed name is written only where it differs from the JS key.
 */
function renderExposureRow(field)
{
    const key = field.key || field.name;
    const nameArg = field.name !== key ? JSON.stringify(field.name) : "";
    if (field.role === "property")
    {
        const editFlags = field.editFlags || expectedEditFlags(field.flags || []);
        const row = PROPERTY_ROW[field.macro]
            || (editFlags.includes("PERSIST") ? "mapPropertyPersisted" : editFlags.includes("WRITE") ? "mapProperty" : "mapPropertyReadOnly");
        return `@be.${row}(${nameArg})`;
    }
    if (!field.macro && !field.flags?.length) return null;
    const flags = renderFlagExpression(field.flags);
    if (field.index !== undefined) return `@be.mapAttribute__Index(${flags}, ${JSON.stringify(field.name)}, ${field.index})`;
    if (field.macro === "MAP_ATTRIBUTE_WITH_CHOOSER")
    {
        const registered = field.enumRegisteredName || field.enumQualifiedName || field.enumType;
        const chooser = registered ? JSON.stringify(registered) : "null";
        return `@be.mapAttributeWithChooser(${flags}, ${chooser}${nameArg ? `, ${nameArg}` : ""})`;
    }
    return `@be.mapAttribute(${flags}${nameArg ? `, ${nameArg}` : ""})`;
}

/** Rows this class's Carbon block maps for members a base exposes, as class-level decorators. */
function renderInheritedRows(rows)
{
    const lines = [];
    for (const row of rows || [])
    {
        const name = JSON.stringify(row.name);
        if (row.kind === "method" && METHOD_ROW[row.macro]) lines.push(renderMethodRow(row, name));
        else if (row.kind === "property" && PROPERTY_ROW[row.macro]) lines.push(`@be.${PROPERTY_ROW[row.macro]}(${name})`);
        else if (row.kind === "attribute")
        {
            const flags = renderFlagExpression(row.flags);
            lines.push(row.macro === "MAP_ATTRIBUTE_WITH_CHOOSER"
                ? `@be.mapAttributeWithChooser(${flags}, ${row.chooser ? JSON.stringify(row.chooser) : "null"}, ${name})`
                : `@be.mapAttribute(${flags}, ${name})`);
        }
    }
    return lines;
}

function renderTypeDecorator(field)
{
    if (field.type?.kind === "rootRef" && field.type.runtimeOnly === true)
    {
        return `resource(${JSON.stringify(field.type.className || "unknown")})`;
    }
    // Carbon's pointer kind: BluePtr/IROOTPTR is a counted reference, BlueWeakRef/IROOTWEAKREF and a raw pointer are weak, a member held by value is embedded.
    const OBJECT_KIND = { rootRef: "object.ref", rootWeak: "object.weak", root: "object.embed" };
    if (OBJECT_KIND[field.kind])
    {
        return `${OBJECT_KIND[field.kind]}("${field.typeArg || field.cppType || "unknown"}")`;
    }
    if (field.kind === "rawStruct" || field.kind === "structList")
    {
        return `${field.kind}("${field.typeArg || field.cppType || "unknown"}")`;
    }
    if (field.kind === "list" || field.kind === "array" || field.kind === "set")
    {
        const options = field.structure && ["list", "array"].includes(field.kind)
            ? `, ${JSON.stringify({ structure: field.structure })}` : "";
        return `${field.kind}(${JSON.stringify(field.typeArg || "unknown")}${options})`;
    }
    if (field.kind === "map")
    {
        return `map(${JSON.stringify(field.typeArg || "unknown")})`;
    }
    if (field.kind === "typedArray")
    {
        return `typedArray("${field.typeArg || "Uint8Array"}")`;
    }
    return field.kind;
}

function renderFieldDecl(field, isJs)
{
    const value = field.default.determinate ? field.default.value : canonicalDefault(field.kind);
    const literal = field.kind === "array" && MATH_EMIT[field.typeArg] && Array.isArray(value)
        ? `[${value.map(item => renderLiteral(item, field.typeArg)).join(", ")}]`
        : renderLiteral(value, field.kind);
    let annotation = renderFieldAnnotation(field, isJs);
    return `${fieldPropertyName(field.key || field.name)}${annotation} = ${literal};`;
}

function renderFieldAnnotation(field, isJs)
{
    if (isJs) return "";

    const mathEmit = MATH_EMIT[field.kind];
    if (mathEmit)
    {
        return `: ${mathEmit.type}`;
    }
    if (field.kind === "map")
    {
        return ": Map<string, unknown>";
    }
    if (field.kind === "set")
    {
        return `: Set<${renderSetElementType(field.typeArg || field.cppType)}>`;
    }
    return "";
}

function renderSetElementType(typeArg)
{
    const type = normalizeCppTypeName(typeArg || "");
    switch (type)
    {
        case "bool": return "boolean";
        case "std::string":
        case "std::wstring":
        case "BlueSharedString":
        case "BlueSharedStringW":
            return "string";
        case "char":
        case "int8_t":
        case "uint8_t":
        case "byte":
        case "int16_t":
        case "short":
        case "uint16_t":
        case "ushort":
        case "int":
        case "int32_t":
        case "long":
        case "uint":
        case "uint32_t":
        case "ulong":
        case "int64_t":
        case "longlong":
        case "uint64_t":
        case "size_t":
        case "ulonglong":
        case "float":
        case "double":
            return "number";
        default:
            return "unknown";
    }
}

function fieldPropertyName(name)
{
    return /^[A-Za-z_$][\w$]*$/.test(name) ? name : `[${JSON.stringify(name)}]`;
}

function methodPropertyName(name)
{
    return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}

function renderLiteral(value, kind)
{
    const mathEmit = MATH_EMIT[kind];
    if (mathEmit)
    {
        const def = HELPER_CREATE_DEFAULT[mathEmit.ns];
        // Fresh per-instance value; create() for zero/identity defaults, else fromValues(...).
        if (!Array.isArray(value) || arraysEqualNums(value, def)) return `${mathEmit.ns}.create()`;
        if (kind === "color" && arraysEqualNums(value, [0, 0, 0, 1])) return "color.createLinear()";
        return `${mathEmit.ns}.fromValues(${value.join(", ")})`;
    }
    if (value && typeof value === "object" && value.__container)
    {
        return value.__container === "map" ? "new Map()" : "new Set()";
    }
    if (value && typeof value === "object" && value.__factory)
    {
        return `new ${value.__factory}()`;
    }
    if (Array.isArray(value)) return `[${value.join(", ")}]`;
    if (value === null || value === undefined)
    {
        if (kind === "list" || kind === "array") return "[]";
        return "null";
    }
    return JSON.stringify(value);
}

/** Each CarbonEngine repository's copyright line, as its own LICENSE file writes it (also listed in LICENSE). */
const CARBON_COPYRIGHT = {
    "audio": "Copyright (c) 2026 Fenris Creations",
    "blue": "Copyright (c) 2026 CCP Games",
    "blueexposure": "Copyright (c) 2026 CCP Games",
    "d3dinfo": "Copyright (c) 2026 Fenris Creations",
    "db": "Copyright (c) 2026 CCP Games",
    "destiny": "Copyright (c) 2026 CCP Games",
    "fsd": "Copyright (c) 2026 CCP Games",
    "geo2": "Copyright (c) 2026 CCP Games",
    "ime": "Copyright (c) 2026 Fenris Creations",
    "imageio": "Copyright (c) 2026 Fenris Creations",
    "imagetools": "Copyright (c) 2026 Fenris Creations",
    "localization": "Copyright (c) 2026 CCP Games",
    "mesh": "Copyright (c) 2026 Fenris Creations",
    "pathfinder": "Copyright (c) 2026 CCP Games",
    "red-to-black-converter": "Copyright (c) 2025 CARBON Development Platform",
    "resources": "Copyright (c) 2025 CCP Games",
    "trinity": "Copyright (c) 2026 Fenris Creations",
    "trinityaudioapi": "Copyright (c) 2026 CCP Games",
    "videoplayer": "Copyright (c) 2026 Fenris Creations",
};

/**
 * The generated file's credit line: the CarbonEngine repository its header comes from, and that repository's holder.
 *
 * @param {string} headerRef Carbon-root-relative source path, such as `trinity/trinity/Eve/EveSpaceScene.h`.
 * @returns {string} The comment line.
 * @throws {Error} When the repository is not in CARBON_COPYRIGHT.
 */
function carbonPortLine(headerRef)
{
    const repository = headerRef.split(/[\\/]/u)[0];
    const copyright = CARBON_COPYRIGHT[repository];
    if (!copyright) throw new Error(`No CarbonEngine copyright line for repository "${repository}" (${headerRef})`);
    return `// Ported from CarbonEngine ${repository} (MIT, ${copyright}) - https://github.com/carbonengine/${repository}`;
}

function resolveSourceHeader(doc)
{
    if (!doc || !doc.source || !doc.sourceRefs) return null;
    const ref = (doc.source.header || [])[0];
    return ref ? doc.sourceRefs[ref] || null : null;
}
