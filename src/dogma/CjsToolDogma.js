/**
 * The dogma topic: what a hull's numbers are, and what they become with skills.
 *
 * ## What this is, in one line
 *
 * Given a type and a set of skill levels, it returns the published attribute
 * values, the values after every modifier that applies, and a trace of what
 * changed each one.
 *
 * ## Why the evaluation is data-driven rather than a table of known bonuses
 *
 * It would be quicker to hard-code "CPU Management gives 5% per level" for a
 * dozen fitting skills. That was rejected: those percentages are data and
 * upstream changes them, the same list would then have to be maintained per
 * game version, and the three versions this serves are already not identical.
 * Infinity carries 7200 dogma effects where Eve carries 3417.
 *
 * So nothing here knows what a skill does. It reads `dogmaEffects.modifierInfo`
 * and applies the arithmetic the data describes, which is the mechanism that
 * data is written for. `CjsToolDogmaOperations` documents the opcodes and works the
 * CPU chain through end to end.
 *
 * ## Attributes are resolved by name, never by number
 *
 * `cpuOutput` is attribute 48 on all three current targets, and this service
 * still looks it up by name every time. Hard-coded IDs are the single most
 * likely thing to be quietly wrong on a target we did not check, and the cost
 * of resolving names is one cached pass over `dogmaAttributes`.
 *
 * ## What it deliberately does not do
 *
 * This evaluates a bare hull. Modules, charges, rigs, subsystems, implants,
 * boosters, fleet effects, heat, and stacking penalties are not applied, and a
 * modifier that would need them is reported in `unsupportedEffects` rather than
 * skipped, with a reason: `requires-fitted-items` (a location modifier acting on
 * modules a bare hull lacks), `unknown-modifier-function`, or
 * `unknown-operation`. `unavailableAttributes` is the matching statement for
 * inputs: absent from this source, or present with no published value.
 * Anything claiming fitting parity with the game or with Pyfa needs all of
 * that first.
 *
 * The service's `GET` form evaluates with no skills and is cacheable by URL;
 * `POST` carries a profile and mutates nothing.
 */

import { CjsToolDogmaProfile } from "./CjsToolDogmaProfile.js";
import {
    ApplyModifiers,
    DogmaOperation,
    KNOWN_MODIFIER_FUNCTIONS,
    SUPPORTED_MODIFIER_FUNCTIONS
} from "./CjsToolDogmaOperations.js";

/** @typedef {import("../sde/CjsToolSdeRepository.js").CjsToolSdeSource} CjsToolSdeSource */
/** @typedef {import("../localisation/CjsToolLocalisation.js").CjsToolLocalisation} CjsToolLocalisation */
/** @typedef {import("../sde/CjsToolSdeDatabase.js").CjsToolSdeTableRecord} CjsToolSdeTableRecord */
/** @typedef {import("../utils.js").JsonValue} JsonValue */
/** @typedef {import("./CjsToolDogmaOperations.js").CjsToolDogmaApplied} CjsToolDogmaApplied */

/**
 * A name read in one language, as `ReadName` answers it.
 *
 * @typedef {object} CjsToolNameText
 * @property {string} text The name.
 * @property {string|null} language The language of `text`; null for a plain-string name.
 */

/**
 * A name as `ResolveName` answers it: the text, its language, and how it was
 * arrived at.
 *
 * @typedef {object} CjsToolResolvedName
 * @property {string} text The name.
 * @property {string|null} language The language of `text`; null for a plain-string name.
 * @property {string} source How the name was arrived at: `published`, or the `NAME_SOURCES` value of a
 *   fallback name.
 * @property {string|null} evidence What corroborates a fallback name; null for a published one.
 * @property {string} [referenceBuild] The reference build a fallback name came from, when known.
 * @property {CjsToolNameText|null} [local] The source's own name beside a fallback name, or null when it
 *   has none.
 */

/**
 * One entry of the attribute catalog, read from a `dogmaAttributes` row.
 *
 * @typedef {object} CjsToolDogmaAttribute
 * @property {number} attributeID The attribute's key.
 * @property {string|null} name The source's code name, or null.
 * @property {number|null} unitID The attribute's unit, or null.
 * @property {number|null} defaultValue The value a type without its own takes, or null.
 * @property {boolean|null} highIsGood Whether a higher value is better, or null.
 * @property {boolean|null} published Whether the attribute is published, or null.
 */

/**
 * One modifier a trained skill applies to a requested attribute.
 *
 * @typedef {object} CjsToolDogmaModifier
 * @property {number} attributeID The modified attribute.
 * @property {string} attribute The modified attribute's code name.
 * @property {number} amount The skill's resolved modifying value.
 * @property {number} operation The dogma operation code, as published.
 * @property {number} effectID The effect carrying the modifier.
 * @property {string|null} effect The effect's name, or null.
 * @property {number} sourceTypeID The skill's type.
 * @property {number} sourceLevel The skill's trained level.
 */

/**
 * A modifier aimed at a requested attribute that the evaluation cannot apply.
 *
 * @typedef {object} CjsToolDogmaUnsupportedEffect
 * @property {number} effectID The effect carrying the modifier.
 * @property {string|null} effect The effect's name, or null.
 * @property {number} attributeID The attribute the modifier targets.
 * @property {string} attribute The attribute's code name.
 * @property {number} sourceTypeID The skill whose effect it is.
 * @property {string|null} func The modifier function, or null.
 * @property {string|null} domain The modifier domain, or null.
 * @property {number|null} operation The dogma operation code, or null.
 * @property {string} reason Why it cannot be applied: `unknown-modifier-function`,
 *   `requires-fitted-items` or `unknown-operation`.
 */

/**
 * What `CjsToolDogma.Evaluate` answers for one type.
 *
 * @typedef {object} CjsToolDogmaEvaluation
 * @property {string} target The source's target.
 * @property {string} provider The source's provider.
 * @property {string} build The source's exact build.
 * @property {number} typeID The evaluated type.
 * @property {CjsToolResolvedName|null} name The type's name, or null when it has none.
 * @property {number|null} groupID The type's group, or null.
 * @property {{mode: string, skillCount: number, skillHash: string}} profile The profile, as
 *   `CjsToolDogmaProfile.Describe` gives it.
 * @property {Array<string>} sections The evaluated sections.
 * @property {Object<string, number>} base Published values by attribute name.
 * @property {Object<string, number>} effective Values after every applied modifier, by attribute name.
 * @property {Array<CjsToolDogmaApplied>} applied One trace entry per applied modifier.
 * @property {Array<CjsToolDogmaUnsupportedEffect>} unsupportedEffects The modifiers on requested
 *   attributes that cannot be applied.
 * @property {Array<{attribute: string, reason: string}>} unavailableAttributes Each requested attribute
 *   with no value, and why: `attribute-not-in-export` or `no-published-value`.
 */

/**
 * Tables this service reads. All four exist on every target checked, and a
 * missing one is reported rather than assumed.
 */
export const DOGMA_TABLES = Object.freeze([ "types", "typeDogma", "dogmaAttributes", "dogmaEffects" ]);

/**
 * The attribute that carries a skill's trained level.
 *
 * Named because the evaluation injects the caller's level into it: a skill's
 * published `skillLevel` is 0 in the data, and every per-level bonus is
 * computed from it.
 */
export const SKILL_LEVEL_ATTRIBUTE = "skillLevel";

/**
 * The sections a caller may request, defined by attribute name.
 *
 * `fitting` is an empty hull's capacity - what the in-game Fitting panel shows
 * before anything is fitted. Sections exist so a caller asks for what it will
 * display: evaluating everything a hull has would apply modifiers nobody reads.
 */
export const DOGMA_SECTIONS = Object.freeze({
    fitting: Object.freeze([
        "cpuOutput",
        "powerOutput",
        "upgradeCapacity",
        "hiSlots",
        "medSlots",
        "lowSlots",
        "rigSlots",
        "turretSlotsLeft",
        "launcherSlotsLeft",
        "droneCapacity",
        "droneBandwidth"
    ]),
    // The three layers together, resistances included, because a hull's
    // survivability is not readable one layer at a time - and the resonances
    // are the same question as the hitpoints they protect.
    defense: Object.freeze([
        "shieldCapacity",
        "shieldRechargeRate",
        "armorHP",
        "hp",
        "shieldEmDamageResonance",
        "shieldThermalDamageResonance",
        "shieldKineticDamageResonance",
        "shieldExplosiveDamageResonance",
        "armorEmDamageResonance",
        "armorThermalDamageResonance",
        "armorKineticDamageResonance",
        "armorExplosiveDamageResonance",
        "emDamageResonance",
        "thermalDamageResonance",
        "kineticDamageResonance",
        "explosiveDamageResonance"
    ]),
    capacitor: Object.freeze([
        "capacitorCapacity",
        "rechargeRate"
    ]),
    // A drone's movement too: entityCruiseSpeed (508) is the speed it orbits its
    // target at, entityFlyRange (416) the distance it orbits at; maxVelocity is
    // its top speed travelling to or from a target.
    navigation: Object.freeze([
        "maxVelocity",
        "agility",
        "warpSpeedMultiplier",
        "entityCruiseSpeed",
        "entityFlyRange"
    ]),
    targeting: Object.freeze([
        "maxTargetRange",
        "maxLockedTargets",
        "signatureRadius",
        "scanResolution",
        "scanRadarStrength",
        "scanLadarStrength",
        "scanMagnetometricStrength",
        "scanGravimetricStrength"
    ]),
    drones: Object.freeze([
        "droneCapacity",
        "droneBandwidth"
    ]),
    // The published requirement pairs, for a caller that cannot use the skills
    // topic - a target with no skills service configured still has these on the
    // type. `skills/types/{id}` remains the better answer where it exists: it
    // resolves the whole closure, and these six pairs are only the first level.
    skillRequirements: Object.freeze([
        "requiredSkill1", "requiredSkill1Level",
        "requiredSkill2", "requiredSkill2Level",
        "requiredSkill3", "requiredSkill3Level",
        "requiredSkill4", "requiredSkill4Level",
        "requiredSkill5", "requiredSkill5Level",
        "requiredSkill6", "requiredSkill6Level"
    ])
});

/** The section used when a caller names none. */
export const DEFAULT_SECTIONS = Object.freeze([ "fitting" ]);

/**
 * Evaluates exact-build hull dogma attributes against an explicit skill profile
 * with modifier traces.
 */
export class CjsToolDogma
{

    #source = null;

    #attributesByName = null;

    #attributesByID = null;

    #effects = null;

    #localisation = null;

    /**
     * `localisation` is optional and only does anything for a source with no
     * English of its own: it names a type from a reference source by ID, with the
     * evidence for that identity attached. See `CjsToolLocalisation`.
     *
     * @param {CjsToolSdeSource} source The open exact-build SDE source to read.
     * @param {object} [options={}] Optional collaborators.
     * @param {CjsToolLocalisation|null} [options.localisation=null] English names by
     *   identity for a source without English of its own.
     */
    constructor(source, { localisation = null } = {})
    {
        this.#source = source;
        this.#attributesByName = null;
        this.#attributesByID = null;
        this.#effects = new Map();
        this.#localisation = localisation;
    }

    /**
     * Target, provider and the exact numeric build every answer was computed from.
     *
     * @returns {{target: string, provider: string, build: string}} The source's identity.
     */
    Identity()
    {
        return {
            target: this.#source.target,
            provider: this.#source.provider,
            build: this.#source.build
        };
    }

    /**
     * Evaluates one type against one profile.
     *
     * Returns null when the type does not exist, so the caller can answer 404
     * rather than an empty result that looks like a hull with no statistics.
     *
     * @param {number|string} typeID The type to evaluate.
     * @param {CjsToolDogmaProfile|object} [profileInput={}] A profile, or the input
     *   `CjsToolDogmaProfile.normalize` accepts.
     * @param {object} [options={}] Evaluation options.
     * @param {string|Array<string>} [options.sections] Keys of `DOGMA_SECTIONS`;
     *   `DEFAULT_SECTIONS` when absent.
     * @param {string|null} [options.language=null] Preferred language for the type's name.
     * @returns {Promise<CjsToolDogmaEvaluation|null>} The identity, type, profile description, sections,
     *   `base` and `effective` values by attribute name, the `applied` trace,
     *   `unsupportedEffects` and `unavailableAttributes`; null when the type does not exist.
     * @throws {TypeError} When the type ID, a section or the profile is invalid.
     */
    async Evaluate(typeID, profileInput = {}, options = {})
    {
        const sections = NormalizeSections(options.sections);
        const language = options.language ?? null;
        const profile = profileInput instanceof CjsToolDogmaProfile
            ? profileInput
            : CjsToolDogmaProfile.normalize(profileInput);

        const id = NormalizeTypeID(typeID);
        const type = await this.#Row("types", id);

        if (!type) return null;

        const attributes = await this.#Attributes();
        const wanted = [];

        for (const section of sections)
        {
            for (const name of DOGMA_SECTIONS[section]) wanted.push(name);
        }

        const requested = new Map();
        const unavailable = [];

        for (const name of new Set(wanted))
        {
            const attribute = attributes.byName.get(name);

            if (!attribute)
            {
                // The name is absent from this source rather than from this
                // type: a real difference between game versions, and the caller
                // needs to see it rather than read a missing key as a zero.
                unavailable.push({ attribute: name, reason: "attribute-not-in-export" });
                continue;
            }

            requested.set(attribute.attributeID, attribute);
        }

        const shipValues = await this.#TypeAttributes(id);
        const base = {};

        for (const [ attributeID, attribute ] of requested)
        {
            const published = shipValues.get(attributeID);
            const value = published ?? attribute.defaultValue ?? null;

            if (value === null)
            {
                unavailable.push({ attribute: attribute.name, reason: "no-published-value" });
                continue;
            }

            base[attribute.name] = value;
        }

        const { modifiers, unsupported } = await this.#SkillModifiers(profile, requested, attributes);
        const effective = { ...base };
        const applied = [];

        for (const [ attributeID, attribute ] of requested)
        {
            if (!(attribute.name in base)) continue;

            const forAttribute = modifiers.filter(modifier => modifier.attributeID === attributeID);

            if (!forAttribute.length) continue;

            const result = ApplyModifiers(base[attribute.name], forAttribute);

            effective[attribute.name] = result.value;
            applied.push(...result.applied);
        }

        return {
            ...this.Identity(),
            typeID: id,
            name: await ResolveName(type, id, language, this.#localisation),
            groupID: type.groupID ?? null,
            profile: profile.Describe(),
            sections,
            base,
            effective,
            applied,
            unsupportedEffects: unsupported,
            unavailableAttributes: unavailable
        };
    }

    /**
     * Every modifier the supplied skills contribute to the requested attributes.
     *
     * Two passes, because a skill's bonus is itself computed. First the skill's
     * own attributes are resolved with its level injected - that is what turns
     * `cpuOutputBonus2` from 5 into 25 at level V - and only then can the ship
     * modifier be given an amount.
     *
     * @param {CjsToolDogmaProfile} profile The skill levels to apply.
     * @param {Map<number, CjsToolDogmaAttribute>} requested Attribute catalog entries the caller asked
     *   for, by attribute ID.
     * @param {{byName: Map<string, CjsToolDogmaAttribute>, byID: Map<number, CjsToolDogmaAttribute>}} attributes The
     *   attribute catalog.
     * @returns {Promise<{modifiers: Array<CjsToolDogmaModifier>, unsupported: Array<CjsToolDogmaUnsupportedEffect>}>} The
     *   applicable modifiers, and the effects that target a requested attribute but
     *   cannot be applied, each with its reason.
     */
    async #SkillModifiers(profile, requested, attributes)
    {
        const modifiers = [];
        const unsupported = [];
        const levelAttribute = attributes.byName.get(SKILL_LEVEL_ATTRIBUTE);

        for (const skill of profile.skills)
        {
            // A level-0 skill contributes nothing by definition, and skipping it
            // early keeps a full untrained character list cheap.
            if (skill.level === 0) continue;

            const dogma = await this.#Row("typeDogma", skill.typeID);

            if (!dogma) continue;

            const self = new Map();

            for (const entry of dogma.dogmaAttributes ?? [])
            {
                self.set(Number(entry.attributeID), Number(entry.value));
            }

            if (levelAttribute) self.set(levelAttribute.attributeID, skill.level);

            const effects = [];

            for (const entry of dogma.dogmaEffects ?? [])
            {
                const effect = await this.#Effect(Number(entry.effectID));

                if (effect) effects.push(effect);
            }

            // Pass one: the skill's own attributes, in operation order.
            for (const effect of effects)
            {
                for (const modifier of effect.modifierInfo ?? [])
                {
                    if (modifier.domain !== "itemID") continue;
                    if (!SUPPORTED_MODIFIER_FUNCTIONS.includes(modifier.func)) continue;

                    const target = Number(modifier.modifiedAttributeID);
                    const amount = self.get(Number(modifier.modifyingAttributeID));
                    const operation = DogmaOperation(modifier.operation);

                    // No value for the modifying attribute means the data does
                    // not give this skill that input at all, so nothing can
                    // apply it. This is also what protects the injected
                    // level: the shared `skillEffect` would otherwise add a
                    // training-time attribute onto `skillLevel` itself.
                    if (amount === undefined || !operation) continue;

                    self.set(target, operation.apply(self.get(target) ?? 0, amount));
                }
            }

            // Pass two: what the skill does to the ship.
            for (const effect of effects)
            {
                for (const modifier of effect.modifierInfo ?? [])
                {
                    if (modifier.domain === "itemID") continue;

                    const attributeID = Number(modifier.modifiedAttributeID);
                    const attribute = requested.get(attributeID);

                    // Only a modifier aimed at something the caller asked for is
                    // interesting - the rest belong to statistics outside this
                    // request, and reporting them would drown the real ones.
                    if (!attribute) continue;

                    const reason = UnsupportedReason(modifier);

                    if (reason)
                    {
                        unsupported.push({
                            effectID: effect.effectID,
                            effect: effect.name ?? null,
                            attributeID,
                            attribute: attribute.name,
                            sourceTypeID: skill.typeID,
                            func: modifier.func ?? null,
                            domain: modifier.domain ?? null,
                            operation: modifier.operation ?? null,
                            reason
                        });
                        continue;
                    }

                    const amount = self.get(Number(modifier.modifyingAttributeID));

                    if (amount === undefined) continue;

                    modifiers.push({
                        attributeID,
                        attribute: attribute.name,
                        amount,
                        operation: modifier.operation,
                        effectID: effect.effectID,
                        effect: effect.name ?? null,
                        sourceTypeID: skill.typeID,
                        sourceLevel: skill.level
                    });
                }
            }
        }

        return { modifiers, unsupported };
    }

    /**
     * Published attribute values for one type, by attribute ID.
     *
     * @param {number} typeID The type whose `typeDogma` row is read.
     * @returns {Promise<Map<number, number>>} Value by attribute ID; empty when the
     *   type has no dogma row.
     */
    async #TypeAttributes(typeID)
    {
        const dogma = await this.#Row("typeDogma", typeID);
        const values = new Map();

        for (const entry of dogma?.dogmaAttributes ?? [])
        {
            values.set(Number(entry.attributeID), Number(entry.value));
        }

        return values;
    }

    /**
     * The attribute catalog, by name and by ID.
     *
     * Read once per open build and held: it is a few thousand small rows, and
     * every evaluation needs the name-to-ID direction.
     *
     * @returns {Promise<{byName: Map<string, CjsToolDogmaAttribute>, byID: Map<number, CjsToolDogmaAttribute>}>} Frozen
     *   catalog entries (`attributeID`, `name`, `unitID`, `defaultValue`, `highIsGood`,
     *   `published`) by code name and by attribute ID.
     */
    async #Attributes()
    {
        if (this.#attributesByName) return { byName: this.#attributesByName, byID: this.#attributesByID };

        const table = this.#source.Table("dogmaAttributes");
        const byName = new Map();
        const byID = new Map();
        let offset = 0;

        for (;;)
        {
            const page = await table.List({ limit: 1000, offset });

            if (!page.length) break;

            for (const record of page)
            {
                const row = Payload(record);
                const attributeID = Number(record.id ?? row._key);
                const entry = Object.freeze({
                    attributeID,
                    // `name` is the source's stable code name. There is no
                    // `displayName` on this table and no localisation, so a
                    // consumer wanting a pretty label must supply its own.
                    name: row.name ?? null,
                    unitID: row.unitID ?? null,
                    defaultValue: row.defaultValue ?? null,
                    highIsGood: row.highIsGood ?? null,
                    published: row.published ?? null
                });

                byID.set(attributeID, entry);
                if (entry.name) byName.set(entry.name, entry);
            }

            offset += page.length;
        }

        this.#attributesByName = byName;
        this.#attributesByID = byID;

        return { byName, byID };
    }

    /**
     * One effect, cached, because skills share effects heavily.
     *
     * @param {number} effectID The `dogmaEffects` key.
     * @returns {Promise<{effectID: number, name: string|null, modifierInfo: Array<Object<string, JsonValue>>}|null>}
     *   The frozen effect, or null when the source has no such effect.
     */
    async #Effect(effectID)
    {
        if (this.#effects.has(effectID)) return this.#effects.get(effectID);

        const row = await this.#Row("dogmaEffects", effectID);
        const effect = row
            ? Object.freeze({
                effectID,
                name: row.name ?? null,
                modifierInfo: Array.isArray(row.modifierInfo) ? row.modifierInfo : []
            })
            : null;

        this.#effects.set(effectID, effect);

        return effect;
    }

    /**
     * One row's payload, or null.
     *
     * @param {string} table The SDE table name.
     * @param {number|string} id The record key.
     * @returns {Promise<Object<string, JsonValue>|null>} The row's payload, or null when absent.
     */
    async #Row(table, id)
    {
        const record = await this.#source.Table(table).Get(String(id));

        return record ? Payload(record) : null;
    }

}

/**
 * The stored row lives under `payload`; older callers handed the row itself
 * around. Reading through one helper keeps that detail in a single place.
 *
 * @param {CjsToolSdeTableRecord|Object<string, JsonValue>|null|undefined} record A stored record, or a bare row.
 * @returns {Object<string, JsonValue>|null} The row, or null when there is none.
 */
export function Payload(record)
{
    return record?.payload ?? record ?? null;
}

/**
 * Picks a language from a localised name dictionary.
 *
 * Never assumes English. Serenity and Infinity carry `zh` and no `en` at all,
 * so an `en`-only reader reports every type on them as nameless.
 *
 * The requested language wins when present, then English, then the
 * dictionary's first language.
 *
 * @param {Object<string, string>|string|null|undefined} value A name dictionary keyed
 *   by language, or a plain string.
 * @param {string|null} [language=null] The preferred language.
 * @returns {{text: string, language: string|null}|null} The chosen text and its
 *   language (null for a plain string), or null when there is no name.
 */
export function ReadName(value, language = null)
{
    if (value === null || value === undefined) return null;
    if (typeof value === "string") return { text: value, language: null };

    const languages = Object.keys(value);

    if (!languages.length) return null;

    const chosen = (language && value[language] !== undefined && language)
        || (value.en !== undefined && "en")
        || languages[0];

    return { text: value[chosen], language: chosen };
}

/**
 * A type's name, in the language asked for, falling back to English by identity.
 *
 * The fallback fires only when English was asked for and the source has none.
 * It carries `source` and `evidence` so a consumer can see that the name came
 * from the reference source rather than this one, and how that identity was
 * corroborated. `local` keeps the source's own name beside it,
 * because a rebranded item should still be displayable under its local name.
 *
 * @param {Object<string, JsonValue>|null} record The type's row.
 * @param {number} typeID The type ID.
 * @param {string|null} language The preferred language.
 * @param {CjsToolLocalisation|null} localisation The English fallback, or null for none.
 * @returns {Promise<CjsToolResolvedName|null>} `text`, `language`, `source` and `evidence`, plus
 *   `local` (and `referenceBuild` when known) for a fallback name; null when the
 *   type has no name.
 */
export async function ResolveName(record, typeID, language, localisation)
{
    const published = ReadName(record?.name, language);

    if (!localisation || language !== "en" || published?.language === "en")
    {
        return published ? { ...published, source: "published", evidence: null } : null;
    }

    const english = await localisation.English(typeID, record);

    if (!english) return published ? { ...published, source: "published", evidence: null } : null;

    return {
        text: english.text,
        language: "en",
        source: english.source,
        evidence: english.evidence,
        ...(english.referenceBuild ? { referenceBuild: english.referenceBuild } : {}),
        local: published
    };
}

/** Why a modifier cannot be applied, or null when it can. */
function UnsupportedReason(modifier)
{
    if (!KNOWN_MODIFIER_FUNCTIONS.includes(modifier.func)) return "unknown-modifier-function";

    // The location functions modify other items in a location - the modules and
    // drones of a fitting. A bare hull has none, so the effect is real and
    // simply out of scope for this slice.
    if (!SUPPORTED_MODIFIER_FUNCTIONS.includes(modifier.func)) return "requires-fitted-items";

    if (!DogmaOperation(modifier.operation)) return "unknown-operation";

    return null;
}

/**
 * Validates the requested sections, rejecting an unknown one at the boundary.
 *
 * @param {string|Array<string>|null|undefined} sections Section names, or nothing
 *   for the default.
 * @returns {Array<string>} The sections, de-duplicated in request order;
 *   `DEFAULT_SECTIONS` when none was named.
 * @throws {TypeError} When a name is not a key of `DOGMA_SECTIONS`.
 */
export function NormalizeSections(sections)
{
    if (sections === undefined || sections === null) return [ ...DEFAULT_SECTIONS ];

    const list = Array.isArray(sections) ? sections : [ sections ];

    if (!list.length) return [ ...DEFAULT_SECTIONS ];

    const normalized = [];

    for (const section of list)
    {
        if (!Object.hasOwn(DOGMA_SECTIONS, section))
        {
            throw new TypeError(`Unknown dogma section: ${section}`);
        }

        if (!normalized.includes(section)) normalized.push(section);
    }

    return normalized;
}

/**
 * Type IDs arrive from paths and JSON bodies alike, so both are checked here.
 *
 * @param {number|string} value The type ID as received.
 * @returns {number} The type ID.
 * @throws {TypeError} When the value is not a positive safe integer.
 */
export function NormalizeTypeID(value)
{
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id <= 0)
    {
        throw new TypeError(`Type ID must be a positive integer: ${value}`);
    }

    return id;
}
