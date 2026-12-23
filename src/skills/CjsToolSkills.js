/**
 * The skills topic: what a thing needs trained, and what a skill unlocks.
 *
 * ## Why this is a service rather than three lookups per caller
 *
 * The SDE never states "the Viator needs these skills" in one place. It
 * states it as six attribute pairs on the type - `requiredSkill1..6` and
 * `requiredSkill1Level..6` - whose IDs are not adjacent (182-184, 277-279, then
 * 1285-1290). Every consumer that wants a skill list therefore reassembles the
 * same join, and gets the pairing wrong in the same way, because the numbering
 * looks regular for the first three and is not.
 *
 * ## Requirements are a tree, not a list
 *
 * A skill has prerequisites of its own: the Viator needs Gallente Hauler at V,
 * which needs Spaceship Command at III. A caller asking "what must I train"
 * wants the closure, and a caller drawing the Show Info panel wants the direct
 * list, so both are returned and neither is derived by the reader.
 *
 * The closure keeps the **highest** level any path demands. Two routes to the
 * same skill at III and V mean V, and reporting III because it was found first
 * would produce a plan that does not actually unlock the hull.
 *
 * ## No authorization, and all three targets
 *
 * This is the published requirement, not anybody's progress. It needs no ESI -
 * which matters, because Serenity and Infinity have none - and works on any
 * prepared SDE.
 */

import { Payload } from "../dogma/CjsToolDogma.js";
import { ResolveName } from "../dogma/CjsToolDogma.js";

/** @typedef {import("../sde/CjsToolSdeRepository.js").CjsToolSdeSource} CjsToolSdeSource */
/** @typedef {import("../dogma/CjsToolDogma.js").CjsToolResolvedName} CjsToolResolvedName */
/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * One skill requirement: the skill, and the level it is required at.
 *
 * @typedef {object} CjsToolSkillRequirement
 * @property {number} typeID The skill's type.
 * @property {CjsToolResolvedName|null} name The skill's name, or null when the type is unknown.
 * @property {number} level The level required.
 */

/**
 * One skill of a requirement closure, at the shallowest depth it is reached.
 *
 * @typedef {object} CjsToolSkillClosureEntry
 * @property {number} typeID The skill's type.
 * @property {CjsToolResolvedName|null} name The skill's name, or null when the type is unknown.
 * @property {number} level The highest level any path requires.
 * @property {number} depth How many requirements away it is; 0 for a direct one.
 */

/**
 * The certificates of one mastery level.
 *
 * @typedef {object} CjsToolSkillMasteryLevel
 * @property {number} level The mastery level.
 * @property {Array<{certificateID: number, name: (CjsToolResolvedName|null)}>} certificates The level's
 *   certificates.
 */

/**
 * What `CjsToolSkills.Requirements` answers for one type.
 *
 * @typedef {object} CjsToolSkillRequirements
 * @property {string} target The source's target.
 * @property {string} provider The source's provider.
 * @property {string} build The source's exact build.
 * @property {number} typeID The type.
 * @property {CjsToolResolvedName|null} name The type's name, or null.
 * @property {Array<CjsToolSkillRequirement>} required The direct requirements, in slot order.
 * @property {Array<CjsToolSkillClosureEntry>} closure Every requirement reachable, shallowest first.
 * @property {Array<CjsToolSkillMasteryLevel>} masteries The mastery certificates, by level.
 */

/**
 * One skill of a training plan.
 *
 * @typedef {object} CjsToolSkillPlanEntry
 * @property {number|null} level The highest level any path requires; null for a requested skill nothing
 *   else requires.
 * @property {number} depth How deep it sits; deepest first is trainable order.
 * @property {boolean} requested Whether it was asked for.
 * @property {Array<number>} requiredBy The skills that require it, ascending.
 * @property {CjsToolResolvedName|null} name The skill's name, or null.
 */

/**
 * One line of a plan's outline: a skill, indented under the skill that requires it.
 *
 * @typedef {object} CjsToolSkillOutlineLine
 * @property {number} typeID The skill's type.
 * @property {CjsToolResolvedName|null} name The skill's name, or null.
 * @property {number|null} level The level required; null for a requested skill.
 * @property {number} depth The indent.
 */

/**
 * What `CjsToolSkills.Plan` answers.
 *
 * @typedef {object} CjsToolSkillPlan
 * @property {string} target The source's target.
 * @property {string} provider The source's provider.
 * @property {string} build The source's exact build.
 * @property {Array<{typeID: number, name: (CjsToolResolvedName|null), level: null}>} requested The
 *   skills asked for that resolve.
 * @property {Object<string, CjsToolSkillPlanEntry>} skills Every skill in the plan, keyed by type ID.
 * @property {Array<CjsToolSkillOutlineLine>} outline One line per requirement edge, depth first.
 */

/**
 * What `CjsToolSkills.Skill` answers for one skill.
 *
 * @typedef {object} CjsToolSkillAnswer
 * @property {string} target The source's target.
 * @property {string} provider The source's provider.
 * @property {string} build The source's exact build.
 * @property {number} typeID The skill's type.
 * @property {CjsToolResolvedName|null} name The skill's name, or null.
 * @property {number|null} rank The training-time multiplier, or null.
 * @property {number|null} primaryAttribute The primary training attribute, or null.
 * @property {number|null} secondaryAttribute The secondary training attribute, or null.
 * @property {Array<CjsToolSkillRequirement>} required The skill's direct requirements.
 * @property {Array<CjsToolSkillRequirement>} unlocks The published types it unlocks, and at which level.
 */

/** Tables this service reads. */
export const SKILLS_TABLES = Object.freeze([ "types", "typeDogma", "dogmaAttributes", "masteries", "certificates" ]);

/**
 * The attribute pairs that carry a requirement.
 *
 * Resolved by name rather than by these IDs, which are listed only to show why
 * the pairing cannot be computed: `requiredSkill4` is 1285 while its level is
 * 1286, but `requiredSkill5` is 1289 with its level at 1287. Anything assuming
 * `skill + 95` or `skill + 1` silently mispairs the last three.
 */
export const REQUIREMENT_SLOTS = Object.freeze([
    { skill: "requiredSkill1", level: "requiredSkill1Level" },
    { skill: "requiredSkill2", level: "requiredSkill2Level" },
    { skill: "requiredSkill3", level: "requiredSkill3Level" },
    { skill: "requiredSkill4", level: "requiredSkill4Level" },
    { skill: "requiredSkill5", level: "requiredSkill5Level" },
    { skill: "requiredSkill6", level: "requiredSkill6Level" }
]);

/** How deep a prerequisite chain may run before we call it a cycle. */
const MAX_DEPTH = 12;

/**
 * Builds direct and transitive exact-build skill requirements from SDE attribute
 * pairs.
 */
export class CjsToolSkills
{

    #source = null;

    #attributes = null;

    #unlocks = null;

    /**
     * Initializes lazy skill-attribute and unlock indexes over one exact-build
     * source.
     *
     * @param {CjsToolSdeSource} source The open exact-build SDE source to read.
     */
    constructor(source)
    {
        this.#source = source;
        this.#attributes = null;
        this.#unlocks = null;
    }

    /**
     * Target, provider and the exact numeric build this answer came from.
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
     * What a type requires, directly and in full.
     *
     * Returns null when the type does not exist, so the route can answer 404
     * rather than "requires nothing", which is a real answer for many types.
     *
     * @param {number|string} typeID The type whose requirements are read.
     * @param {object} [options={}] Answer options.
     * @param {string|null} [options.language=null] Language to prefer for names.
     * @returns {Promise<CjsToolSkillRequirements|null>} The identity, the type's ID and name, the
     *   `required` direct list, the `closure` ordered shallowest first, and its
     *   `masteries`; null when the type does not exist.
     */
    async Requirements(typeID, options = {})
    {
        const id = Number(typeID);
        const language = options.language ?? null;
        const type = await this.#Row("types", id);

        if (!type) return null;

        const direct = await this.#Direct(id, language);
        const closure = await this.#Closure(direct, language);

        return {
            ...this.Identity(),
            typeID: id,
            name: await ResolveName(type, id, language, null),
            required: direct,
            // Sorted deepest last so a caller can train straight down the list.
            closure: closure.sort((left, right) => left.depth - right.depth || left.typeID - right.typeID),
            masteries: await this.#Masteries(id, language)
        };
    }

    /**
     * What must be trained to reach one or more skills.
     *
     * The other two answers start from a **thing** - a hull needs these skills.
     * This one starts from the **skills themselves**, which is the question
     * anyone planning training actually has. Targets are skill identifiers
     * only; the route also accepts a POST body for plans too long for a query
     * string, and tolerates `id:level` by discarding the level.
     *
     * Several targets are merged rather than answered separately, because the
     * useful answer is one plan. Two ships wanting the same skill at III and V
     * is one entry at V, not two lists to reconcile by hand - and reconciling
     * them by hand is exactly where a consumer takes the first level it sees
     * and produces a plan that does not unlock the second ship.
     *
     * A requested skill appears in the plan as itself, carrying `requested`,
     * with no level of its own; a requested skill that is also another's
     * prerequisite takes the level that prerequisite demands. The answer
     * carries `skills` (collapsed, keyed by id) and `outline` (see `#Outline`).
     *
     * @param {Array<number|string|{typeID: number|string}>} targets Wanted skills.
     * @param {object} [options] Answer options.
     * @param {string} [options.language] Language to prefer for names.
     * @returns {Promise<CjsToolSkillPlan|null>} The plan, or null when no target resolves.
     */
    async Plan(targets, options = {})
    {
        const language = options.language ?? null;
        const wanted = [];

        // Skill identifiers, nothing else. A level was taken here once and it
        // was noise: a skill's prerequisites are fixed on the skill and do not
        // vary with the level being trained to, so asking the caller for one
        // invited a number that could only ever be ignored.
        for (const target of Array.isArray(targets) ? targets : [])
        {
            const id = Number(target?.typeID ?? target);

            if (!Number.isSafeInteger(id) || id <= 0) continue;

            const row = await this.#Row("types", id);

            if (!row) continue;

            wanted.push({ typeID: id, name: await ResolveName(row, id, language, null), level: null });
        }

        if (!wanted.length) return null;

        // Seeded with the targets themselves so a requested skill that is also
        // somebody else's prerequisite merges to the higher of the two.
        const merged = new Map();

        for (const entry of wanted)
        {
            const existing = merged.get(entry.typeID);

            if (!merged.has(entry.typeID)) merged.set(entry.typeID, { ...entry, depth: 0, requested: true, requiredBy: [] });
        }

        let frontier = [ ...merged.values() ];
        let depth = 0;

        while (frontier.length && depth < MAX_DEPTH)
        {
            const next = [];

            for (const entry of frontier)
            {
                for (const parent of await this.#Direct(entry.typeID, language))
                {
                    const existing = merged.get(parent.typeID);

                    // Same rule as the closure: the highest level any path
                    // demands wins, and the shallowest depth is kept so the
                    // ordering below stays meaningful.
                    if (existing)
                    {
                        // A requested skill has no level of its own; a required
                        // one keeps the highest any path demands.
                        existing.level = existing.level === null ? parent.level : Math.max(existing.level, parent.level);
                        existing.depth = Math.min(existing.depth, entry.depth + 1);

                        // Every skill that demanded it, not just the first. This
                        // is a graph rather than a tree: one plan here has a
                        // single skill required by three different targets, so a
                        // singular parent would silently drop two of the reasons
                        // it is in the plan.
                        if (!existing.requiredBy.includes(entry.typeID)) existing.requiredBy.push(entry.typeID);
                        continue;
                    }

                    const seeded = {
                        ...parent,
                        depth: entry.depth + 1,
                        requested: false,
                        requiredBy: [ entry.typeID ],
                    };

                    merged.set(parent.typeID, seeded);
                    next.push(seeded);
                }
            }

            frontier = next;
            depth++;
        }

        // Keyed by skill, because that is how a consumer uses it: "do I have
        // this one, and at what level". A list would make every lookup a scan,
        // and the same skill can be reached by several paths.
        //
        // Deliberately NOT nested. The edges are here as `requiredBy`, so a
        // caller wanting a tree builds one from a single source of truth; two
        // representations of the same graph in one payload can disagree, and
        // this one would, because a skill required by three targets appears
        // three times in a tree and once here.
        const skills = {};

        for (const entry of [ ...merged.values() ].sort((left, right) => right.depth - left.depth || left.typeID - right.typeID))
        {
            skills[String(entry.typeID)] = {
                level: entry.level,
                // Deepest first is trainable order: a prerequisite is deeper
                // than the thing it unlocks, so following the keys in order
                // never reaches a skill whose own requirements are untrained.
                depth: entry.depth,
                requested: entry.requested,
                requiredBy: entry.requiredBy.sort((left, right) => left - right),
                name: entry.name ?? null,
            };
        }

        return {
            ...this.Identity(),
            requested: wanted,
            skills,
            outline: await this.#Outline(wanted, language, 0),
        };
    }

    /**
     * The same requirements as the game draws them: one line per edge.
     *
     * Not the same answer as `skills`, and both are needed on one screen. This
     * is a depth-first expansion with repeats preserved - the panel shows
     * Spaceship Command five times at I through V, once per parent that demands
     * it, and Capital Ships twice - because the panel explains WHY each
     * requirement is there. `depth` is the indent.
     *
     * `skills` is the same graph collapsed: one entry per skill at the highest
     * level any path demands. That is what a training plan and a skill-point
     * total need, and rendering it would silently drop the repeats the panel is
     * made of.
     *
     * @param {Array<{typeID: number, name: CjsToolResolvedName|null, level: number|null}>} nodes
     *   The skills at this depth.
     * @param {string|null} language Language to prefer for names.
     * @param {number} depth The indent of `nodes`; nothing is expanded at
     *   `MAX_DEPTH` or deeper.
     * @returns {Promise<Array<CjsToolSkillOutlineLine>>}
     *   One line per edge, each followed by its own prerequisites.
     */
    async #Outline(nodes, language, depth)
    {
        if (depth >= MAX_DEPTH) return [];

        const lines = [];

        for (const node of nodes)
        {
            lines.push({
                typeID: node.typeID,
                name: node.name ?? null,
                level: node.level,
                depth,
            });

            lines.push(...await this.#Outline(await this.#Direct(node.typeID, language), language, depth + 1));
        }

        return lines;
    }

    /**
     * One skill: what it costs to train, what it needs, and what it opens up.
     *
     * `unlocks` is the reverse of every other answer here and the reason this
     * service holds an index at all - the SDE has no such direction. Unpublished
     * types are left out of it, so a retired duplicate never appears as
     * something a skill opens up.
     *
     * @param {number|string} typeID The skill's type ID.
     * @param {object} [options={}] Answer options.
     * @param {string|null} [options.language=null] Language to prefer for names.
     * @returns {Promise<CjsToolSkillAnswer|null>} The identity, the skill's ID and name, its
     *   `rank`, `primaryAttribute` and `secondaryAttribute`, its `required` skills,
     *   and the published types it `unlocks`; null when the type does not exist.
     */
    async Skill(typeID, options = {})
    {
        const id = Number(typeID);
        const language = options.language ?? null;
        const type = await this.#Row("types", id);

        if (!type) return null;

        const values = await this.#Values(id);
        const attributes = await this.#Attributes();
        const Value = name => values.get(attributes.byName.get(name)?.attributeID);
        const unlocks = await this.#Unlocks();
        const opened = [];

        for (const entry of unlocks.get(id) ?? [])
        {
            const unlocked = await this.#Row("types", entry.typeID);

            if (!unlocked || unlocked.published !== true) continue;

            opened.push({
                typeID: entry.typeID,
                name: await ResolveName(unlocked, entry.typeID, language, null),
                level: entry.level
            });
        }

        return {
            ...this.Identity(),
            typeID: id,
            name: await ResolveName(type, id, language, null),
            // The training-time multiplier. Named `skillTimeConstant` in the
            // SDE and "rank" everywhere a player would read it.
            rank: Value("skillTimeConstant") ?? null,
            primaryAttribute: Value("primaryAttribute") ?? null,
            secondaryAttribute: Value("secondaryAttribute") ?? null,
            required: await this.#Direct(id, language),
            unlocks: opened.sort((left, right) => left.typeID - right.typeID)
        };
    }

    /**
     * The requirements written on one type, in slot order.
     *
     * A requirement with no level attribute is reported at level 1.
     *
     * @param {number} typeID The type whose `requiredSkill` pairs are read.
     * @param {string|null} language Language to prefer for names.
     * @returns {Promise<Array<CjsToolSkillRequirement>>}
     *   One entry per filled slot.
     */
    async #Direct(typeID, language)
    {
        const values = await this.#Values(typeID);
        const attributes = await this.#Attributes();
        const required = [];

        for (const slot of REQUIREMENT_SLOTS)
        {
            const skillAttribute = attributes.byName.get(slot.skill);
            const levelAttribute = attributes.byName.get(slot.level);

            if (!skillAttribute || !levelAttribute) continue;

            const skillTypeID = values.get(skillAttribute.attributeID);
            const level = values.get(levelAttribute.attributeID);

            if (!skillTypeID) continue;

            const skill = await this.#Row("types", skillTypeID);

            required.push({
                typeID: Number(skillTypeID),
                name: skill ? await ResolveName(skill, skillTypeID, language, null) : null,
                // A requirement with no level is a requirement at I; the SDE
                // omits the level rather than writing 1.
                level: level === undefined ? 1 : Number(level)
            });
        }

        return required;
    }

    /**
     * Every skill reachable from a direct list, at the highest level demanded.
     *
     * Breadth-first, with a depth cap standing in for a cycle check: the SDE
     * should not contain one, and an unbounded walk on data that did would hang
     * the request rather than answer it.
     *
     * @param {Array<CjsToolSkillRequirement>} direct The
     *   type's direct requirements, at depth 0.
     * @param {string|null} language Language to prefer for names.
     * @returns {Promise<Array<CjsToolSkillClosureEntry>>}
     *   One entry per skill, at its shallowest depth.
     */
    async #Closure(direct, language)
    {
        const found = new Map();
        let frontier = direct.map(entry => ({ ...entry, depth: 0 }));
        let depth = 0;

        while (frontier.length && depth < MAX_DEPTH)
        {
            const next = [];

            for (const entry of frontier)
            {
                const existing = found.get(entry.typeID);

                // The highest level any path demands wins. Taking the first
                // would produce a plan that does not unlock the thing.
                if (existing)
                {
                    if (entry.level > existing.level) existing.level = entry.level;
                    if (entry.depth < existing.depth) existing.depth = entry.depth;
                    continue;
                }

                found.set(entry.typeID, { ...entry });

                for (const parent of await this.#Direct(entry.typeID, language))
                {
                    next.push({ ...parent, depth: entry.depth + 1 });
                }
            }

            frontier = next;
            depth++;
        }

        return [ ...found.values() ];
    }

    /**
     * The mastery certificates for a type, by level.
     *
     * @param {number} typeID The type whose `masteries` row is read.
     * @param {string|null} language Language to prefer for certificate names.
     * @returns {Promise<Array<CjsToolSkillMasteryLevel>>}
     *   The levels in ascending order; empty when the type has no masteries.
     */
    async #Masteries(typeID, language)
    {
        const row = await this.#Row("masteries", typeID);

        if (!row) return [];

        const levels = [];

        for (const entry of row._value ?? [])
        {
            const certificates = [];

            for (const certificateID of entry._value ?? [])
            {
                const certificate = await this.#Row("certificates", certificateID);

                certificates.push({
                    certificateID: Number(certificateID),
                    name: certificate?.name
                        ? await ResolveName(certificate, certificateID, language, null)
                        : null
                });
            }

            levels.push({ level: Number(entry._key), certificates });
        }

        return levels.sort((left, right) => left.level - right.level);
    }

    /**
     * Skill to the types that require it, built once.
     *
     * A whole pass over `typeDogma` - 26828 rows on one reference build -
     * because the SDE publishes only the forward direction. Held afterwards, since the
     * question "what does this skill let me use" is asked far more than once.
     *
     * @returns {Promise<Map<number, Array<{typeID: number, level: number}>>>} The
     *   requiring types and the level each needs, by skill type ID.
     */
    async #Unlocks()
    {
        if (this.#unlocks) return this.#unlocks;

        const attributes = await this.#Attributes();
        const pairs = REQUIREMENT_SLOTS
            .map(slot => [ attributes.byName.get(slot.skill)?.attributeID, attributes.byName.get(slot.level)?.attributeID ])
            .filter(([ skill, level ]) => skill && level);

        const table = this.#source.Table("typeDogma");
        const unlocks = new Map();
        let offset = 0;

        for (;;)
        {
            const page = await table.List({ limit: 1000, offset });

            if (!page.length) break;

            for (const record of page)
            {
                const values = new Map((Payload(record)?.dogmaAttributes ?? [])
                    .map(entry => [ Number(entry.attributeID), Number(entry.value) ]));

                for (const [ skillAttribute, levelAttribute ] of pairs)
                {
                    const skillTypeID = values.get(skillAttribute);

                    if (!skillTypeID) continue;

                    if (!unlocks.has(skillTypeID)) unlocks.set(skillTypeID, []);

                    unlocks.get(skillTypeID).push({
                        typeID: Number(record.id),
                        level: values.get(levelAttribute) ?? 1
                    });
                }
            }

            offset += page.length;
        }

        this.#unlocks = unlocks;

        return unlocks;
    }

    /**
     * Published attribute values for one type, by attribute ID.
     *
     * @param {number|string} typeID The type whose `typeDogma` row is read.
     * @returns {Promise<Map<number, number>>} Value by attribute ID; empty when the
     *   type has no dogma row.
     */
    async #Values(typeID)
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
     * The attribute catalog, by name.
     *
     * Read once and held.
     *
     * @returns {Promise<{byName: Map<string, {attributeID: number, name: string}>}>}
     *   Each attribute's ID by code name.
     */
    async #Attributes()
    {
        if (this.#attributes) return this.#attributes;

        const table = this.#source.Table("dogmaAttributes");
        const byName = new Map();
        let offset = 0;

        for (;;)
        {
            const page = await table.List({ limit: 1000, offset });

            if (!page.length) break;

            for (const record of page)
            {
                const name = Payload(record)?.name;

                if (name) byName.set(name, { attributeID: Number(record.id), name });
            }

            offset += page.length;
        }

        this.#attributes = { byName };

        return this.#attributes;
    }

    /**
     * Reads one SDE table row and unwraps its payload envelope.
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
