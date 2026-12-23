// carbon-class core — schema-driven runtime-class emitter.
//
// Pure ESM module (no process.exit, no console). All functions are deterministic and
// throw Error objects carrying a `.code` for the CLI to map to exit codes:
//   - "schema-doc-missing" / "schema-doc-ambiguous" -> exit 3
// Everything else (usage) is handled by the CLI layer.
//
// See format-carbon carbon-class SPEC Part B. C++ spelling, IO/type and default
// mappings are owned by this emitter; they are not runtime conversion APIs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isResourcePathMember } from "./schemaResourcePaths.js";
import { normalizeSchemaClassPurpose } from "./schemaClassPurposes.js";
import { createSchemaDocResolver, deriveCarbonLineage } from "./lineage.js";

export { createSchemaDocResolver, deriveCarbonLineage };

/** @typedef {import("./lineage.js").CjsToolSchemaDocResolver} CjsToolSchemaDocResolver */
/** @typedef {import("./lineage.js").CjsToolCarbonLineage} CjsToolCarbonLineage */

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
 *
 * An explicit `schema` path wins; otherwise `className` is looked up in the
 * named family's index, or across every family when none is named.
 *
 * @param {object} [options={}] Where to find the document.
 * @param {string} [options.schema] Path of the schema document itself.
 * @param {string} [options.schemaRoot] Schema root; the default root when absent.
 * @param {string} [options.family] Family to look the class up in.
 * @param {string} [options.className] Blue or C++ class name to look up.
 * @returns {{doc: object, schemaPath: string, schemaRoot: string, family: ?string}} The parsed document, its path,
 * the root member paths resolve against, and its family.
 * @throws {Error} When the document cannot be found (`code` `schema-doc-missing`) or the class matches more than
 * one family (`code` `schema-doc-ambiguous`).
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
 * family: the first internal, non-interface parent whose own document has a
 * class body.
 *
 * @param {?object} doc Scanned schema document.
 * @param {object} [options={}] Lookup options.
 * @param {string} [options.schemaRoot] Schema root the parent documents are read from.
 * @param {string} [options.family] Family of the document; the document's own when absent.
 * @returns {?string} The parent's C++ class name, or null when no parent qualifies.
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
 *
 * @param {object} doc Scanned schema document.
 * @param {object} [options={}] Derivation options.
 * @param {string} [options.schemaRoot] Schema root parent and enum documents are read from; the default root when
 * absent.
 * @param {string} [options.family] Family of the document; the document's own when absent.
 * @param {boolean} [options.includeInherited=false] Keep members a base class already exposes.
 * @returns {{fields: object[], methods: object[], fallback: ?object, meta: object}} The expected fields and
 * methods, the no-detail fallback, and the class metadata.
 * @throws {Error} When two fields need the same storage key; the error carries `code` `field-key-collision`.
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
    // Rows this class's Carbon block maps for a member a base already exposes: written above the class.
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
            numOptional: method.numOptional,
            description: method.description || null
        });
    }

    return methods;
}

const HELPER_CREATE_DEFAULT = {
    vec2: [0, 0], vec3: [0, 0, 0], vec4: [0, 0, 0, 0], quat: [0, 0, 0, 1],
    mat3: IDENTITY_MAT3, mat4: IDENTITY_MAT4
};

// Explicit expected records may carry the canonical reference descriptor.
// Keep it intact while adapting to the tool's existing kind/typeArg view;
// native schema derivation never infers the runtime-only fact.
function explicitReferenceField(field)
{
    return field.type?.kind === "rootRef"
        ? { ...field, kind: "rootRef", typeArg: field.type.className ?? null }
        : field;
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
 * Carbon's base list and exposure table as the define bag's relations and their imports.
 * `extends` is the base that carries state; `inherit` is every C++ base, the first included; `interfaces` is one
 * entry per MAP_INTERFACE row other than IRoot and the class itself, which the define implies; `chainTo` is
 * EXPOSURE_CHAINTO. A class Carbon cannot place (unimportable name) is named in a review comment instead of being
 * dropped silently.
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
    // Carbon's C++ base list, in its order, the first included.
    const inherit = (lineage.bases || []).map(base => take(base.name)).filter(Boolean);
    // IRoot and the class itself come with `be.define`; every other row is written.
    const interfaces = lineage.exposed ? lineage.interfaces.filter(name => name !== "IRoot").map(take).filter(Boolean) : [];
    const chainTo = lineage.exposed ? take(lineage.chainTo) : null;
    return { baseClass, exposed: Boolean(lineage.exposed), imports: [ ...imports ].filter(([ , from ]) => from), inherit, interfaces, chainTo, review };
}

/**
 * Render a source-shaped class file from derived expected fields.
 * options: { js, doc, sourceRefs, exposureRows, cppMethods } (cppMethods: the C++ method names of the class and its
 * bases, from the carbon-blue reports, so glue knows when its exposed name is already a method's).
 *
 * @param {{fields?: object[], methods?: object[], meta?: object}} expected Result of `deriveExpectedFields`.
 * @param {object} [options={}] Rendering options.
 * @param {boolean} [options.js=false] Emit plain JavaScript; false adds TypeScript annotations.
 * @param {object} [options.doc={}] Scanned schema document of the class.
 * @param {CjsToolCarbonLineage} [options.lineage] Carbon lineage; derived from `doc` when absent.
 * @param {CjsToolSchemaDocResolver} [options.resolveDoc] Resolves a base class's document, for the derived lineage.
 * @param {function(string): (string|null)} [options.importFor] Returns the module a named class is imported
 * from, or null when it cannot be imported.
 * @param {Object<string, {import: string, from: string}>} [options.enumImportMap={}] Enums imported from a shared
 * subpath rather than inlined.
 * @param {Array<object>} [options.exposureRows] The scan's exposure rows for the class, in source order.
 * @param {Set<string>} [options.cppMethods=new Set()] The C++ method names of the class and its bases.
 * @returns {string} The rendered class file text.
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
    const cppMethods = options.cppMethods ?? new Set();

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
    const classDoc = purpose || `${jsClassName} (${family}) - generated${meta.shapeHash ? ` from schema shapeHash ${shortHash(meta.shapeHash)}` : ""}.`;
    // A Carbon class Blue does not expose says so in its JSDoc.
    lines.push(carbonLineage.exposed ? `/** ${classDoc} */` : `/**\n * ${classDoc}\n *\n * @carbon\n */`);
    for (const line of renderDefineBag(className, carbonLineage, fields, methods, meta.inheritedRows, options.exposureRows, cppMethods)) lines.push(line);
    lines.push(`export class ${jsClassName}${baseClass ? ` extends ${baseClass}` : ""}`);
    lines.push("{");
    lines.push("");

    fields.forEach((field, index) =>
    {
        if (index > 0) lines.push("");
        const fieldDoc = `${field.member || field.name} (${field.cppType || field.kind}${field.enumType ? ` - enum ${field.enumType}` : ""})${field.flags.length ? ` [${field.flags.join(", ")}]` : ""}`;
        if (field.role !== "property")
        {
            lines.push(`  /** ${fieldDoc} */`);
            if (field.binary) lines.push("  @type.binary");
            lines.push(`  @type.${renderTypeDecorator(field)}`);
            if (field.enumType) lines.push(`  @type.enum("${field.enumRegisteredName || field.enumType}")`);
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
            // The declaration is on the first accessor; another carries only its own JSDoc.
            if (accessorIndex) lines.push("");
            for (const line of jsdocLines(accessorIndex ? `Carbon property setter ${accessor.target}.` : fieldDoc, [ "@notImplemented" ])) lines.push(`  ${line}`);
            if (!accessorIndex)
            {
                if (field.binary) lines.push("  @type.binary");
                lines.push(`  @type.${renderTypeDecorator(field)}`);
                if (field.enumType) lines.push(`  @type.enum("${field.enumRegisteredName || field.enumType}")`);
            }
            const parameter = accessor.kind === "set" ? (isJs ? "value" : "value: unknown") : "";
            const annotation = !isJs && accessor.kind === "get" ? ": unknown" : "";
            lines.push(`  ${accessor.kind} ${fieldPropertyName(field.key || field.name)}(${parameter})${annotation}`);
            lines.push("  {");
            lines.push(`    throw new Error("${className}.${accessor.target} is not implemented in CarbonEngineJS.");`);
            lines.push("  }");
        });
    });

    const emittedMethods = methods.filter(method => !isPythonConstruction(method));
    if (fields.length && emittedMethods.length) lines.push("");

    emittedMethods.forEach((method, index) =>
    {
        if (index > 0) lines.push("");
        const jsName = methodJsName(method, cppMethods);
        // A glue method takes the exposed name, so its JS name is not Carbon's.
        const renamed = method.target && method.target !== jsName ? [ `@renamed ${method.target}` ] : [];
        // Glue that takes or returns a PyObject is an exposed method like any other: ported, its argument unpacking dropped.
        for (const line of jsdocLines(renderMethodComment(method), [ "@notImplemented", ...renamed ])) lines.push(`  ${line}`);
        lines.push(`  ${renderMethodDecl(jsName, isJs)}`);
        lines.push("  {");
        lines.push(`    throw new Error("${className}.${jsName} is not implemented in CarbonEngineJS.");`);
        lines.push("  }");
    });

    const ownedEnums = Array.isArray(meta.ownedEnums) ? meta.ownedEnums : [];
    ownedEnums.forEach((entry, index) =>
    {
        if (fields.length || emittedMethods.length || index > 0) lines.push("");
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
        if (fields.length || emittedMethods.length || ownedEnums.length || index > 0) lines.push("");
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
        if (fields.length || emittedMethods.length || ownedEnums.length || referencedEnums.length || index > 0) lines.push("");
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

/** The description a method's JSDoc opens with: the exposed name, the C++ method it maps, the macro and the native signature. */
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
    return `Carbon method ${method.name}${target}${macro}${contract}.${signature}`;
}

/** A JSDoc block: the description, a blank line, then each tag. */
function jsdocLines(description, tags)
{
    return [ "/**", ` * ${description}`, " *", ...tags.map(tag => ` * ${tag}`), " */" ];
}

/** A Python glue method's name: PyX or _PyX (py__init__ too), XFromScript, or XPython. */
const GLUE_METHOD = /^_?[Pp]y(?=[A-Z_])|FromScript$|Python$/;

/** The C++ methods Python construction maps; with the exposed name `__init__`, construction has no JavaScript method. */
const PYTHON_CONSTRUCTION = new Set([ "__init__", "Py__init__", "py__init__" ]);

/**
 * Whether a method is Python construction, which has no JavaScript method and no row.
 *
 * @param {object} method An expected method record.
 * @returns {boolean} True for `__init__` or a method mapping one of construction's C++ methods.
 */
function isPythonConstruction(method)
{
    return method.name === "__init__" || PYTHON_CONSTRUCTION.has(method.target || "");
}

/**
 * A method's JavaScript name: the C++ method it maps keeps its Carbon name, and Python glue takes the exposed name,
 * unless the class or a base already has a C++ method of that name: then the glue keeps its own (Tr2Mesh's
 * PySetGeometryRes beside SetGeometryRes, Tr2Mesh.cpp:202-206), and a porter folds it into that method when it only
 * calls it.
 *
 * @param {object} method An expected method record.
 * @param {Set<string>} cppMethods The C++ method names of the class and its bases.
 * @returns {string} The name.
 */
function methodJsName(method, cppMethods)
{
    if (!method.target || !GLUE_METHOD.test(method.target)) return method.target || method.name;
    return cppMethods.has(method.name) ? method.target : method.name;
}

function renderMethodDecl(name, isJs, tsReturnType = "never")
{
    const annotation = isJs ? "" : ": unknown[]";
    const returnType = isJs ? "" : `: ${tsReturnType}`;
    return `${methodPropertyName(name)}(...args${annotation})${returnType}`;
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
 *
 * @param {?Array<{name: string, values: Array<object>, ownerClass?: string}>} enums Schema enum entries; entries
 * with an owner class or no values are skipped.
 * @param {object} [options={}] Rendering options.
 * @param {boolean} [options.js=false] Emit JavaScript only; false adds the TypeScript declarations.
 * @param {boolean} [options.header=true] Start with the generated-file header; false leaves it out.
 * @returns {string} The rendered enum module text.
 * @throws {Error} When two standalone enums share a name; the error carries `code` `duplicate-enum-export`.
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
/** A method macro's mode in a bag row; plain MAP_METHOD has none. */
const METHOD_MODE = { MAP_METHOD: null, MAP_METHOD_AND_WRAP: "be.WRAP", MAP_METHOD_AND_WRAP_OPTIONAL_ARGS: "be.WRAP_OPTIONAL_ARGS", MAP_METHOD_AS_METHOD: "be.AS_METHOD" };
/** A property macro's row kind. */
const PROPERTY_KIND = { MAP_PROPERTY: "be.PROP", MAP_PROPERTY_READONLY: "be.PROP_RO", MAP_PROPERTY_PERSISTED: "be.PROP_PERSISTED" };

/** Carbon's flags as written, as the runtime's `be.` constants: `be.READWRITE | be.PERSIST`. */
function renderFlagExpression(flags)
{
    const names = (flags || []).map(flag => String(flag).toUpperCase()).filter(flag => FLAG_NAMES.has(flag));
    return names.length ? names.map(flag => `be.${flag}`).join(" | ") : "be.NONE";
}

/**
 * One method row: `[ be.METHOD, name, mode?, numOptional?, method? ]`, the JS method last when it is not the exposed
 * name, `undefined` holding plain MAP_METHOD's mode place before it. MAP_METHOD_AND_WRAP_OPTIONAL_ARGS carries Carbon's
 * optional-argument count, which the runtime requires (BlueExposureMacrosPython.h:140).
 *
 * @param {{macro: string, name: string, blueName?: string, numOptional?: number}} method The method or row.
 * @param {string|null} jsName The JS method, or null when it is the exposed name.
 * @returns {string} The row.
 * @throws {Error} When an optional-args row has no count: neither the schema nor the scan's rows recorded it.
 */
function renderMethodRow(method, jsName)
{
    const name = method.blueName || method.name;
    const parts = [ "be.METHOD", JSON.stringify(name) ];
    const mode = METHOD_MODE[method.macro];
    if (method.macro === "MAP_METHOD_AND_WRAP_OPTIONAL_ARGS")
    {
        if (!Number.isSafeInteger(method.numOptional))
            throw new Error(`${name}: MAP_METHOD_AND_WRAP_OPTIONAL_ARGS has no numOptional; give the carbon-blue scan's rows.`);
        parts.push(mode, String(method.numOptional));
    }
    else if (mode) parts.push(mode);
    else if (jsName && jsName !== name) parts.push("undefined");
    if (jsName && jsName !== name) parts.push(JSON.stringify(jsName));
    return `[ ${parts.join(", ")} ]`;
}

/**
 * The row for one stored or live member, or null when Carbon does not expose it. The JS key is written only where it
 * differs from the exposed name, and always on an index row.
 *
 * @param {object} field An expected field record.
 * @returns {string|null} The row.
 */
function renderFieldRow(field)
{
    const key = field.key || field.name;
    const name = JSON.stringify(field.name);
    const keyPart = key !== field.name ? `, ${JSON.stringify(key)}` : "";
    if (field.role === "property")
    {
        const editFlags = field.editFlags || expectedEditFlags(field.flags || []);
        const kind = PROPERTY_KIND[field.macro]
            || (editFlags.includes("PERSIST") ? "be.PROP_PERSISTED" : editFlags.includes("WRITE") ? "be.PROP" : "be.PROP_RO");
        return `[ ${kind}, ${name}${keyPart} ]`;
    }
    if (!field.macro && !(field.flags && field.flags.length)) return null;
    const flags = renderFlagExpression(field.flags);
    if (field.index !== undefined) return `[ be.ATTR_INDEX, ${name}, ${flags}, ${field.index}, ${JSON.stringify(key)} ]`;
    if (field.macro === "MAP_ATTRIBUTE_WITH_CHOOSER")
    {
        const registered = field.enumRegisteredName || field.enumQualifiedName || field.enumType;
        return `[ be.ATTR_CHOOSER, ${name}, ${flags}, ${registered ? JSON.stringify(registered) : "null"}${keyPart} ]`;
    }
    return `[ be.ATTR, ${name}, ${flags}${keyPart} ]`;
}

/** A row this class's Carbon block maps for a member a base exposes. */
function renderInheritedRow(row)
{
    if (row.kind === "method" && row.macro in METHOD_MODE) return renderMethodRow(row, null);
    if (row.kind === "property" && PROPERTY_KIND[row.macro]) return `[ ${PROPERTY_KIND[row.macro]}, ${JSON.stringify(row.name)} ]`;
    if (row.kind !== "attribute") return null;
    const flags = renderFlagExpression(row.flags);
    return row.macro === "MAP_ATTRIBUTE_WITH_CHOOSER"
        ? `[ be.ATTR_CHOOSER, ${JSON.stringify(row.name)}, ${flags}, ${row.chooser ? JSON.stringify(row.chooser) : "null"} ]`
        : `[ be.ATTR, ${JSON.stringify(row.name)}, ${flags} ]`;
}

/**
 * The class's define, as Carbon writes one EXPOSURE_BEGIN ... EXPOSURE_END block: `@be.define({ name, inherit,
 * interfaces, members, chainTo })` for a class Blue exposes, `@meta.define({ name, carbon, inherit })` for a Carbon
 * class it does not. Members are one row per macro line: in Carbon's order when the carbon-blue scan's rows for the
 * class are given (`exposureRows`, each `{ kind, name, numOptional? }` in source order, which also supply an
 * optional-argument count the schema lacks), otherwise attributes, properties, then methods as the schema lists them.
 * Python construction has no row.
 *
 * @param {string} className The registered (Carbon) name.
 * @param {object} lineage From renderCarbonLineage.
 * @param {Array<object>} fields The expected fields.
 * @param {Array<object>} methods The expected methods.
 * @param {Array<object>|undefined} inheritedRows Rows for members a base exposes.
 * @param {Array<object>|undefined} exposureRows The scan's rows for the class, or undefined.
 * @param {Set<string>} cppMethods The C++ method names of the class and its bases.
 * @returns {string[]} The decorator's lines.
 */
function renderDefineBag(className, lineage, fields, methods, inheritedRows, exposureRows, cppMethods)
{
    const name = JSON.stringify(className.split(".").join("::"));
    if (!lineage.exposed)
    {
        const entries = [ `name: ${name}`, `carbon: ${name}` ];
        if (lineage.inherit.length) entries.push(`inherit: [ ${lineage.inherit.join(", ")} ]`);
        return [ "@meta.define({", ...entries.map((entry, index) => `  ${entry}${index < entries.length - 1 ? "," : ""}`), "})" ];
    }

    const scanned = Array.isArray(exposureRows) ? exposureRows : [];
    const position = (family, rowName) =>
    {
        const index = scanned.findIndex(row => row.kind === family && row.name === rowName);
        return index < 0 ? Infinity : index;
    };
    const scannedCount = (rowName) =>
    {
        const row = scanned.find(item => item.kind === "METHOD" && item.name === rowName);
        return row ? row.numOptional : undefined;
    };

    const rows = [];
    for (const field of fields)
    {
        const text = renderFieldRow(field);
        if (text) rows.push({ text, at: position(field.role === "property" ? "PROP" : "ATTR", field.name) });
    }
    for (const row of inheritedRows || [])
    {
        const family = row.kind === "method" ? "METHOD" : row.kind === "property" ? "PROP" : "ATTR";
        const text = renderInheritedRow(row.kind === "method" ? { ...row, numOptional: row.numOptional ?? scannedCount(row.name) } : row);
        if (text) rows.push({ text, at: position(family, row.name) });
    }
    for (const method of methods)
    {
        if (!(method.macro in METHOD_MODE) || isPythonConstruction(method)) continue;
        const exposed = method.blueName || method.name;
        const text = renderMethodRow({ ...method, numOptional: method.numOptional ?? scannedCount(exposed) }, methodJsName(method, cppMethods));
        rows.push({ text, at: position("METHOD", exposed) });
    }
    const icacheable = scanned.findIndex(row => row.kind === "ICACHEABLE");
    if (icacheable >= 0) rows.push({ text: "[ be.ICACHEABLE_METHODS ]", at: icacheable });
    // A stable sort keeps the schema's order among rows the scan does not place.
    rows.sort((a, b) => a.at - b.at);

    const entries = [ `  name: ${name}` ];
    if (lineage.inherit.length) entries.push(`  inherit: [ ${lineage.inherit.join(", ")} ]`);
    if (lineage.interfaces.length) entries.push(`  interfaces: [ ${lineage.interfaces.join(", ")} ]`);
    entries.push(rows.length ? `  members: [\n${rows.map(row => `    ${row.text}`).join(",\n")}\n  ]` : "  members: []");
    if (lineage.chainTo) entries.push(`  chainTo: ${lineage.chainTo}`);
    return [ "@be.define({", ...entries.join(",\n").split("\n"), "})" ];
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
