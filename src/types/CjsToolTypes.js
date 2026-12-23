import { ReadDerivation } from "../sde/CjsToolSdeDerivations.js";
import { ReadName } from "../dogma/CjsToolDogma.js";
// One owner for the `.red` -> `.black` and case rule. It was verified once,
// against every planet family, and a second copy is a second thing to get wrong.
import { ToResourcePath } from "../map/CjsToolMap.js";

/** @typedef {import("../sde/CjsToolSdeRepository.js").CjsToolSdeSource} CjsToolSdeSource */
/** @typedef {import("../localisation/CjsToolLocalisation.js").CjsToolLocalisation} CjsToolLocalisation */
/** @typedef {import("../sde/CjsToolSdeDatabase.js").CjsToolSdeTableRecord} CjsToolSdeTableRecord */
/** @typedef {import("../sde/build/buildTypeExtras.js").CjsToolTypeExtras} CjsToolTypeExtras */
/** @typedef {import("../dogma/CjsToolDogma.js").CjsToolNameText} CjsToolNameText */
/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * One composed answer about a type: its identity, and the fields the published
 * SDE does not carry.
 *
 * A composed answer rather than a table row. `sde/types/{id}` already returns
 * the published row and must go on meaning exactly that - it is the source's
 * own data and nothing else. This topic is where readings that are ours get
 * combined with it, which is the same separation the sidecar keeps on disk.
 *
 * Deliberately narrow. `dogma`, `industry` and `skills` are their own answers,
 * they are expensive, and a panel wants them separately anyway. Widening this
 * to absorb them would make every type lookup pay for all three.
 *
 * Every resolved text is `{ text, language }`: the requested language when the
 * source has it, else English, else the first language present, and it
 * reports which one it got. A zh-primary target carries no `en` at all, so a
 * reader that assumes English sees nothing. The sidecar is the derivation
 * file `typeExtras_v1.json` beside the SDE database.
 *
 * @typedef {object} CjsToolTypeAnswer
 * @property {number} typeID The type.
 * @property {number} [basePrice] Copied from the type's row.
 * @property {number} [capacity] Copied from the type's row.
 * @property {number} [factionID] Copied from the type's row.
 * @property {number} [groupID] Copied from the type's row.
 * @property {number} [iconID] Copied from the type's row.
 * @property {number} [graphicID] Copied from the type's row.
 * @property {number} [marketGroupID] Copied from the type's row.
 * @property {number} [mass] Copied from the type's row.
 * @property {number} [metaGroupID] Copied from the type's row.
 * @property {number} [metaLevel] Copied from the type's row.
 * @property {number} [packagedVolume] Copied from the type's row.
 * @property {number} [portionSize] Copied from the type's row.
 * @property {boolean} [published] Copied from the type's row.
 * @property {number} [raceID] Copied from the type's row.
 * @property {number} [radius] Copied from the type's row.
 * @property {number} [techLevel] Copied from the type's row.
 * @property {number} [volume] Copied from the type's row.
 * @property {CjsToolNameText} [name] The type's name.
 * @property {CjsToolNameText} [description] The type's description.
 * @property {Array<number>} [manufacturers] The NPC corporations that manufacture it.
 * @property {Object<string, CjsToolNameText>} [manufacturerNames] Their names, keyed by corporation ID.
 * @property {CjsToolNameText} [quote] The show-info quote.
 * @property {CjsToolNameText} [quoteAuthor] The quote's attribution.
 * @property {CjsToolNameText} [groupName] The group's name.
 * @property {CjsToolNameText} [metaGroupName] The meta group's name.
 * @property {CjsToolNameText} [factionName] The faction's name.
 * @property {CjsToolNameText} [raceName] The race's name.
 * @property {number} [categoryID] The group's category.
 * @property {CjsToolNameText} [categoryName] The category's name.
 * @property {{model?: string, iconFolder?: string}} [graphics] Loadable paths for the type's graphic.
 */

/**
 * One member of a variation family.
 *
 * @typedef {object} CjsToolTypeVariation
 * @property {number} typeID The member's type.
 * @property {CjsToolNameText} [name] Its name.
 * @property {number} [groupID] Its group.
 * @property {CjsToolNameText} [groupName] The group's name.
 * @property {number} [categoryID] The group's category.
 */

/**
 * What `CjsToolTypes.Variations` answers: one variation family, anchored on
 * its parent.
 *
 * @typedef {object} CjsToolTypeVariations
 * @property {number} typeID The type asked about.
 * @property {number} parentTypeID The family's parent; the type itself when it names none.
 * @property {Array<CjsToolTypeVariation>} variations The parent first, then each published variation.
 */

/**
 * One bonus, with its text and unit resolved.
 *
 * @typedef {object} CjsToolTypeBonus
 * @property {CjsToolNameText} text The bonus text, markup included.
 * @property {number} [bonus] The bonus value.
 * @property {number} [importance] The source's ordering weight.
 * @property {number} [unitID] The value's unit.
 * @property {CjsToolNameText} [unit] The unit's display name.
 */

/**
 * The bonuses one skill gives a hull.
 *
 * @typedef {object} CjsToolTypeSkillBonuses
 * @property {number} skillTypeID The skill.
 * @property {Array<CjsToolTypeBonus>} bonuses Its bonuses, by ascending importance.
 * @property {CjsToolNameText} [skillName] The skill's name.
 */

/**
 * What `CjsToolTypes.Traits` answers.
 *
 * @typedef {object} CjsToolTypeTraits
 * @property {number} typeID The type.
 * @property {Array<CjsToolTypeSkillBonuses>} skillBonuses The per-skill bonuses.
 * @property {Array<CjsToolTypeBonus>} roleBonuses The role bonuses, by ascending importance.
 */

/**
 * One mastery level of a hull, and the skills it requires.
 *
 * @typedef {object} CjsToolTypeMasteryLevel
 * @property {number} level The mastery level, from 1.
 * @property {number} certificateCount The certificates read for it.
 * @property {Array<{typeID: number, level: number, name?: CjsToolNameText}>} requirements Each required
 *   skill, at the highest level any of the certificates requires.
 */

/**
 * What `CjsToolTypes.Mastery` answers.
 *
 * @typedef {object} CjsToolTypeMastery
 * @property {number} typeID The type.
 * @property {boolean} complete Whether every certificate could be read; `levels` is empty when not.
 * @property {Array<CjsToolTypeMasteryLevel>} levels The mastery levels, ascending.
 */

/** Identity fields taken straight from the source's own row. */
const IDENTITY = Object.freeze([
    "basePrice", "capacity", "factionID", "groupID", "iconID", "graphicID",
    "marketGroupID", "mass", "metaGroupID", "metaLevel", "packagedVolume",
    "portionSize", "published", "raceID", "radius", "techLevel", "volume",
]);

/**
 * What a type is, in words as well as identifiers.
 *
 * Each entry names the identifier the answer already carries, the table that
 * labels it, and the field the label lands in. A consumer showing "Frigate"
 * beside a hull otherwise reads four tables to say four words, and every one of
 * those reads is a chance to join on the wrong build or forget the language.
 */
const TAXONOMY = Object.freeze([
    Object.freeze({ id: "groupID", table: "groups", name: "groupName" }),
    Object.freeze({ id: "metaGroupID", table: "metaGroups", name: "metaGroupName" }),
    Object.freeze({ id: "factionID", table: "factions", name: "factionName" }),
    Object.freeze({ id: "raceID", table: "races", name: "raceName" }),
]);

/**
 * The certificate field each mastery tier reads, by the source's own index.
 *
 * The SDE stores five levels as five *named* fields on one skill row rather
 * than as a list, so the tier index is the only thing that says which field to
 * read.
 */
const MASTERY_TIERS = Object.freeze([
    "basic", "standard", "improved", "advanced", "elite",
]);

/**
 * Composes one type identity with derived fields that the published SDE does not
 * carry.
 */
export class CjsToolTypes
{

    #source = null;

    #localisation = null;

    #extras = null;

    /** Whether #extras holds the loaded answer, which may be null for a build without the sidecar. */
    _extrasLoaded = false;

    #corporations = null;

    /** Whether #corporations holds the loaded answer, which may be null for a build without the table. */
    _corporationsLoaded = false;

    /**
     * Initializes lazy type extras and corporation joins over one exact-build
     * source.
     *
     * @param {CjsToolSdeSource} source Exact-build SDE source with `Table(name)`, `LoadTables(names)`, an optional
     * `DatabaseFile()`, and its `target`, `game`, `provider` and `build`.
     * @param {object} [options={}] Composition options.
     * @param {?CjsToolLocalisation} [options.localisation=null] English-name service for the source, such as
     * `CjsToolLocalisation`.
     */
    constructor(source, options = {})
    {
        this.#source = source;
        this.#localisation = options.localisation ?? null;
        this._extrasLoaded = false;
        this._corporationsLoaded = false;
    }

    /**
     * What this answer is built from, for a caller checking provenance.
     *
     * @returns {Readonly<{target: string, game: string, provider: string, build: string}>} The source's identity.
     */
    Identity()
    {
        return Object.freeze({
            target: this.#source.target,
            game: this.#source.game,
            provider: this.#source.provider,
            build: this.#source.build,
        });
    }

    /**
     * Composes one type.
     *
     * @param {number|string} typeID Type identifier.
     * @param {object} [options] Answer options.
     * @param {string} [options.language] Language to prefer for resolved text.
     * @returns {Promise<CjsToolTypeAnswer|null>} The composed type, or null when unknown.
     */
    async Answer(typeID, options = {})
    {
        const key = String(typeID);
        const row = (await this.#source.Table("types").Get(key))?.payload ?? null;

        if (!row) return null;

        const language = options.language ?? null;
        const answer = { typeID: Number(key) };

        for (const field of IDENTITY)
        {
            if (row[field] !== undefined) answer[field] = row[field];
        }

        for (const field of [ "name", "description" ])
        {
            const read = ReadName(row[field], language);

            if (read) answer[field] = read;
        }

        await this.#Compose(answer, row, key, language);

        return answer;
    }

    /**
     * The types that are variations of the same thing this one is.
     *
     * The SDE models this as one pointer: a variation names its parent, and
     * the parent names nobody. So the answer is anchored on the parent - a
     * caller asking about a Tech II hull means "what else is this ship", not
     * "what descends from this exact row" - and the parent is included, first.
     * Faction hulls are not variations: they carry no `variationParentTypeID`.
     *
     * @param {number|string} typeID Type identifier.
     * @param {object} [options] Answer options.
     * @param {string} [options.language] Language to prefer for resolved text.
     * @returns {Promise<CjsToolTypeVariations|null>} The composed answer, or null when unknown.
     */
    async Variations(typeID, options = {})
    {
        const key = String(typeID);
        const selected = (await this.#source.Table("types").Get(key))?.payload ?? null;

        if (!selected) return null;

        const language = options.language ?? null;
        const parentID = Number(selected.variationParentTypeID) || Number(key);
        const rows = new Map([ [ parentID, null ] ]);

        for (const item of await this.#Find("types", "variationParentTypeID", parentID))
        {
            const id = Number(item?.payload?._key ?? item?.id);

            // Unpublished types are the source's own record of things removed
            // from the game. Listing them beside current hulls presents a
            // Tech I frigate nobody can fly as a choice.
            if (id && item.payload?.published !== false) rows.set(id, item.payload);
        }

        const variations = [];

        for (const [ id, row ] of rows)
        {
            const payload = row ?? (await this.#Record("types", id));

            if (!payload) continue;

            const entry = { typeID: id };
            const name = ReadName(payload.name, language);

            if (name) entry.name = name;
            if (payload.groupID) entry.groupID = Number(payload.groupID);

            const group = payload.groupID ? await this.#Record("groups", payload.groupID) : null;
            const groupName = ReadName(group?.name, language);
            const categoryID = Number(group?.categoryID);

            if (groupName) entry.groupName = groupName;
            if (Number.isFinite(categoryID)) entry.categoryID = categoryID;

            variations.push(entry);
        }

        return { typeID: Number(key), parentTypeID: parentID, variations };
    }

    /**
     * What a hull is good at: its per-skill bonuses and its role bonuses.
     *
     * The text is the source's own, markup included - it carries
     * `<a href=showinfo:3307>` links naming the things a bonus applies to, and
     * stripping them here would throw away the only machine-readable part of a
     * human sentence. A consumer that cannot render links strips them; one that
     * can, resolves them.
     *
     * The number is kept apart from the sentence because that is how the SDE
     * stores it: "5" and "% bonus to Large Hybrid Turret rate of fire" are two
     * fields, and joining them into one string is a presentation decision this
     * layer does not get to make for everybody.
     *
     * @param {number|string} typeID Type identifier.
     * @param {object} [options] Answer options.
     * @param {string} [options.language] Language to prefer for resolved text.
     * @returns {Promise<CjsToolTypeTraits|null>} The composed answer, or null when unknown.
     */
    async Traits(typeID, options = {})
    {
        const key = String(typeID);

        if (!await this.#Record("types", key)) return null;

        const language = options.language ?? null;
        const row = await this.#Record("typeBonus", key);
        const answer = { typeID: Number(key), skillBonuses: [], roleBonuses: [] };

        // A type with no bonus row is the ordinary case, not a failure: most
        // things in the game have no traits at all.
        if (!row) return answer;

        for (const entry of row.types ?? [])
        {
            const skillTypeID = Number(entry?._key);

            if (!skillTypeID) continue;

            const bonuses = await this.#Bonuses(entry._value, language);

            if (!bonuses.length) continue;

            const group = { skillTypeID, bonuses };
            const name = ReadName((await this.#Record("types", skillTypeID))?.name, language);

            if (name) group.skillName = name;

            answer.skillBonuses.push(group);
        }

        answer.roleBonuses = await this.#Bonuses(row.roleBonuses, language);

        return answer;
    }

    /**
     * One bonus list, with its unit resolved and its order made explicit:
     * ascending by the source's `importance`, which is not its array order.
     *
     * @param {?Array<Object<string, JsonValue>>} records Source bonus records; absent gives an empty list.
     * @param {?string} language Language to prefer for resolved text.
     * @returns {Promise<Array<CjsToolTypeBonus>>} Each bonus with its resolved `text`, and its `bonus`, `importance`, `unitID` and
     * `unit` where the source has them; records with no text are skipped.
     */
    async #Bonuses(records, language)
    {
        const bonuses = [];

        for (const record of records ?? [])
        {
            const text = ReadName(record?.bonusText, language);

            if (!text) continue;

            const bonus = { text };
            const value = Number(record.bonus);
            const unitID = Number(record.unitID);
            const importance = Number(record.importance);

            if (Number.isFinite(value)) bonus.bonus = value;
            if (Number.isFinite(importance)) bonus.importance = importance;

            if (Number.isFinite(unitID))
            {
                bonus.unitID = unitID;

                // The unit is a lookup, not a hardcoded "%". Consumers all
                // special-case 105 because nothing told them what else exists.
                const unit = ReadName((await this.#Record("dogmaUnits", unitID))?.displayName, language);

                if (unit) bonus.unit = unit;
            }

            bonuses.push(bonus);
        }

        return bonuses.sort((left, right) => (left.importance ?? 0) - (right.importance ?? 0));
    }

    /**
     * The skills each mastery level of a hull requires.
     *
     * A three-table join - masteries name certificates, certificates name
     * skills, and each certificate states a different level per mastery tier -
     * and the highest requirement across the certificates in a tier wins.
     *
     * `complete` is part of the answer because a partial join cannot support a
     * mastery claim, and the failure is silent in the worst direction: an
     * unreadable certificate drops its requirements, and a requirement set that
     * lost members looks *easier*, which reads as a mastery already achieved.
     * So an incomplete join answers with no levels and says why.
     *
     * @param {number|string} typeID Type identifier.
     * @param {object} [options] Answer options.
     * @param {string} [options.language] Language to prefer for resolved text.
     * @returns {Promise<CjsToolTypeMastery|null>} The composed answer, or null when unknown.
     */
    async Mastery(typeID, options = {})
    {
        const key = String(typeID);

        if (!await this.#Record("types", key)) return null;

        const language = options.language ?? null;
        const row = await this.#Record("masteries", key);
        const answer = { typeID: Number(key), complete: true, levels: [] };

        if (!row) return answer;

        const certificates = new Map();

        for (const entry of row._value ?? [])
        {
            for (const value of entry?._value ?? [])
            {
                const id = Number(value);

                if (!id || certificates.has(id)) continue;

                certificates.set(id, await this.#Record("certificates", id));
            }
        }

        if ([ ...certificates.values() ].some(record => !record))
        {
            return { ...answer, complete: false };
        }

        for (const entry of row._value ?? [])
        {
            const tier = Number(entry?._key);
            const field = MASTERY_TIERS[tier];

            if (!field) continue;

            const required = new Map();
            let certificateCount = 0;

            for (const value of entry?._value ?? [])
            {
                const certificate = certificates.get(Number(value));

                if (!certificate) continue;

                certificateCount++;

                for (const skill of certificate.skillTypes ?? [])
                {
                    const skillTypeID = Number(skill?._key ?? skill?.typeID);
                    const level = Number(skill?.[field]);

                    // Level 0 is the SDE saying this skill is not required at
                    // this tier, not a requirement of zero.
                    if (!skillTypeID || !(level >= 1 && level <= 5)) continue;
                    if (level > (required.get(skillTypeID) ?? 0)) required.set(skillTypeID, level);
                }
            }

            const requirements = [];

            for (const [ skillTypeID, level ] of required)
            {
                const requirement = { typeID: skillTypeID, level };
                const name = ReadName((await this.#Record("types", skillTypeID))?.name, language);

                if (name) requirement.name = name;

                requirements.push(requirement);
            }

            // Tier is a zero-based index in the SDE and a one-based level
            // everywhere it is shown. Converting here means one place gets it
            // wrong instead of every consumer.
            answer.levels.push({ level: tier + 1, certificateCount, requirements });
        }

        answer.levels.sort((left, right) => left.level - right.level);

        return answer;
    }

    /**
     * Rows matching one field, or an empty list when the query cannot run. At
     * most 200 rows are returned.
     *
     * @param {string} table Source table name.
     * @param {string} field Field to match.
     * @param {number|string} value Value to match, compared as a string.
     * @returns {Promise<Array<CjsToolSdeTableRecord>>} The matching rows.
     */
    async #Find(table, field, value)
    {
        try
        {
            const found = await this.#source.Table(table).Find(field, String(value), { limit: 200 });

            return Array.isArray(found) ? found : found?.items ?? [];
        }
        catch
        {
            return [];
        }
    }

    /**
     * Adds the fields the SDE may not carry.
     *
     * Order is SDE, then sidecar, then silence. The SDE wins where both could
     * answer: it is the target's own data, and the sidecar exists only to fill
     * what an acquired SDE could not carry.
     *
     * A field with no reading is **omitted**, never defaulted. Three answers are
     * distinct and the consumer needs all three: absent means we have no reading
     * for this type, an empty list means the reading says it has none, and a
     * value is that reading's answer. Only a few hundred of some fifty thousand
     * types carry these, so absent is the ordinary case rather than the edge.
     *
     * @param {CjsToolTypeAnswer} answer Answer being composed; fields are added to it.
     * @param {Object<string, JsonValue>} row The type's source row.
     * @param {string} key Type identifier, as a string.
     * @param {?string} language Language to prefer for resolved text.
     * @returns {Promise<void>} Resolves once the fields are added.
     */
    async #Compose(answer, row, key, language)
    {
        const sidecar = (await this.#Extras())?.types?.[key] ?? null;
        const manufacturers = row.manufacturers ?? sidecar?.manufacturers ?? null;

        if (manufacturers)
        {
            answer.manufacturers = manufacturers.map(Number);

            const names = await this.#ManufacturerNames(answer.manufacturers, language);

            // Beside the identifiers, never instead of them. The identifier is
            // the join key into npcCorporations and stays primary; the name is
            // added because corporation names are per-world, and this answer
            // knows which world it is serving while a consumer joining by hand
            // has to get that right in every consumer, forever.
            if (names) answer.manufacturerNames = names;
        }

        for (const field of [ "quote", "quoteAuthor" ])
        {
            const read = ReadName(row[field] ?? sidecar?.[field], language);

            if (read) answer[field] = read;
        }

        await this.#ComposeTaxonomy(answer, language);
        await this.#ComposeGraphics(answer);
    }

    /**
     * Where this type's artwork lives, as loadable paths.
     *
     * Same shape as the map topic's: `graphicID` is the provenance pointer and
     * `graphics` maps a role to a path the resource route actually serves. The
     * SDE names a `.red` container that is not served, so emitting its
     * string verbatim hands a consumer an address that 404s and makes a naming
     * convention look like a missing asset.
     *
     * @param {CjsToolTypeAnswer} answer Answer being composed; `graphics` is added when the type's graphic has paths.
     * @returns {Promise<void>} Resolves once the paths are added.
     */
    async #ComposeGraphics(answer)
    {
        if (!answer.graphicID) return;

        const graphic = await this.#Record("graphics", answer.graphicID);

        if (!graphic) return;

        const graphics = {};

        if (graphic.graphicFile) graphics.model = ToResourcePath(graphic.graphicFile);

        // The folder, not a file: an icon name is composed from it, and
        // which name depends on what is being shown.
        if (graphic.iconFolder) graphics.iconFolder = ToResourcePath(graphic.iconFolder);

        if (Object.keys(graphics).length) answer.graphics = graphics;
    }

    /**
     * Names the type's group, meta group and faction, and its category.
     *
     * Names beside the identifiers, as with manufacturers: the identifier is
     * the join key and stays primary, and the name is added because it is
     * per-world and per-language, and this answer knows which world and which
     * language it is serving while a consumer joining by hand has to get that
     * right in every consumer, forever.
     *
     * The category is the group's, not the type's - the SDE puts
     * `categoryID` on the group - and it is the field that answers "is this a
     * ship", which is the question a consumer most often reaches for a raw
     * table to settle.
     *
     * Anything unreadable is omitted rather than defaulted, and a failed lookup
     * never fails the type: an answer with identifiers alone is strictly better
     * than no answer over a missing label.
     *
     * @param {CjsToolTypeAnswer} answer Answer being composed; the names and the category are added to it.
     * @param {?string} language Language to prefer for resolved text.
     * @returns {Promise<void>} Resolves once the names are added.
     */
    async #ComposeTaxonomy(answer, language)
    {
        for (const entry of TAXONOMY)
        {
            const identifier = answer[entry.id];

            if (!identifier) continue;

            const record = await this.#Record(entry.table, identifier);
            const read = ReadName(record?.name, language);

            if (read) answer[entry.name] = read;

            if (entry.table !== "groups" || !record) continue;

            const categoryID = Number(record.categoryID);

            if (!Number.isFinite(categoryID)) continue;

            answer.categoryID = categoryID;

            const category = ReadName((await this.#Record("categories", categoryID))?.name, language);

            if (category) answer.categoryName = category;
        }
    }

    /**
     * One source row, or null when the table or the record is absent.
     *
     * @param {string} table Source table name.
     * @param {number|string} id Record identifier.
     * @returns {Promise<?Object<string, JsonValue>>} The record's payload, or null.
     */
    async #Record(table, id)
    {
        try
        {
            return (await this.#source.Table(table).Get(String(id)))?.payload ?? null;
        }
        catch
        {
            return null;
        }
    }

    /**
     * Resolves manufacturer names from this build's own corporation table.
     *
     * @param {number[]} identifiers Manufacturer corporation identifiers.
     * @param {?string} language Language to prefer for resolved text.
     * @returns {Promise<?Object<string, {text: string, language: ?string}>>} Names keyed by identifier, or null when
     * the table is absent or no name resolves.
     */
    async #ManufacturerNames(identifiers, language)
    {
        const corporations = await this.#Corporations();

        if (!corporations) return null;

        const names = {};

        for (const identifier of identifiers)
        {
            const read = ReadName(corporations[String(identifier)]?.name, language);

            if (read) names[String(identifier)] = read;
        }

        return Object.keys(names).length ? names : null;
    }

    /**
     * The sidecar, or null.
     *
     * Absent is normal and not an error: a source that carries these fields
     * itself has no sidecar, and one that has neither simply answers without
     * them. Where the file comes from is not this package's concern - it
     * consumes a documented name beside the database and asks nothing else.
     *
     * @returns {Promise<?CjsToolTypeExtras>} The `typeExtras` derivation, read once, or null when there is none.
     */
    async #Extras()
    {
        if (this._extrasLoaded) return this.#extras;

        const file = this.#source.DatabaseFile?.();

        this.#extras = file ? await ReadDerivation(file, "typeExtras") : null;
        this._extrasLoaded = true;

        return this.#extras;
    }

    /**
     * This build's corporation names, loaded once, or null when absent.
     *
     * @returns {Promise<?Object<string, Object<string, JsonValue>>>} The `npcCorporations` table keyed by corporation identifier, or null.
     */
    async #Corporations()
    {
        if (this._corporationsLoaded) return this.#corporations;

        try
        {
            const tables = await this.#source.LoadTables([ "npcCorporations" ]);

            this.#corporations = tables?.npcCorporations ?? null;
        }
        catch
        {
            // A source without the table answers with identifiers alone, which
            // is strictly better than failing the whole type lookup over a name.
            this.#corporations = null;
        }

        this._corporationsLoaded = true;

        return this.#corporations;
    }

}

export default CjsToolTypes;
