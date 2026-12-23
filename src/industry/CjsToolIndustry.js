/**
 * The industry topic: what a type is made from, and what it breaks down into.
 *
 * ## The distinction this whole service exists to keep
 *
 * Two lists of materials attach to a ship and they are not the same list:
 *
 * - **manufacturing inputs** - `blueprints.activities.manufacturing.materials`,
 *   what you must supply to *build* one from its blueprint;
 * - **reprocessed materials** - `typeMaterials`, what you *get back* when one is
 *   reprocessed. This is the in-game "Reprocessed materials" panel.
 *
 * They overlap enough to look interchangeable and are never equal. Presenting
 * one as the other produces a plausible, wrong shopping list, so they are
 * separate fields here and neither is ever derived from the other.
 *
 * ## Public and base, by construction
 *
 * Everything here comes from the published SDE, so it needs no
 * authorization: it is the *recipe*, not anybody's blueprint. A pilot's owned
 * copies, their material and time efficiency, facility and rig bonuses, the
 * system cost index, taxes, and invention outcomes are all later inputs that
 * modify this answer. None of them may overwrite it - the base recipe is what
 * they are applied to. ESI has no endpoint for this recipe at all; its
 * blueprint endpoints return owned instances, which is why the SDE is
 * required.
 *
 * ## Finding a blueprint from its product
 *
 * `blueprints` is keyed by the blueprint's own type, and a caller has the ship.
 * The reverse direction is not published, so it is built once per open build by
 * reading the table through - about 5000 rows on every current target - and
 * held. That is cheap enough not to need a derivation artifact, and it stays
 * correct when a target ships a different blueprint set, which two of the three
 * already do.
 */

import { Payload, ResolveName } from "../dogma/CjsToolDogma.js";

/** @typedef {import("../sde/CjsToolSdeRepository.js").CjsToolSdeSource} CjsToolSdeSource */
/** @typedef {import("../localisation/CjsToolLocalisation.js").CjsToolLocalisation} CjsToolLocalisation */
/** @typedef {import("../dogma/CjsToolDogma.js").CjsToolResolvedName} CjsToolResolvedName */
/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * One named item of a recipe or of a reprocessing yield.
 *
 * @typedef {object} CjsToolIndustryItem
 * @property {number} typeID The item's type.
 * @property {CjsToolResolvedName|null} name The type's name, or null when the type is unknown.
 * @property {number|null} quantity How many, or null when the entry gives none.
 * @property {number} [probability] The product's chance; invention products only.
 */

/**
 * One named skill an activity requires.
 *
 * @typedef {object} CjsToolIndustrySkill
 * @property {number} typeID The skill's type.
 * @property {CjsToolResolvedName|null} name The skill's name, or null when the type is unknown.
 * @property {number|null} level The level required, or null when the entry gives none.
 */

/**
 * A blueprint's manufacturing recipe.
 *
 * @typedef {object} CjsToolIndustryManufacturing
 * @property {number|null} time The activity's time, or null.
 * @property {Array<CjsToolIndustryItem>} materials What it consumes.
 * @property {Array<CjsToolIndustryItem>} products What it makes.
 * @property {Array<CjsToolIndustrySkill>} skills What it requires.
 */

/**
 * The blueprint that produces a type.
 *
 * @typedef {object} CjsToolIndustryBlueprint
 * @property {number} typeID The blueprint's type.
 * @property {CjsToolResolvedName|null} name The blueprint's name, or null.
 * @property {number|null} maxProductionLimit The most runs one job takes, or null.
 * @property {Array<string>} activities The blueprint's activity names, sorted.
 * @property {CjsToolIndustryManufacturing|null} manufacturing The manufacturing recipe, or null when the
 *   blueprint has none.
 */

/**
 * What `CjsToolIndustry.Type` answers for one type.
 *
 * @typedef {object} CjsToolIndustryAnswer
 * @property {string} target The source's target.
 * @property {string} provider The source's provider.
 * @property {string} build The source's exact build.
 * @property {{typeID: number, name: (CjsToolResolvedName|null), groupID: (number|null)}} type The type.
 * @property {CjsToolIndustryBlueprint|null} blueprint The blueprint that produces it, or null.
 * @property {Array<CjsToolIndustryItem>} reprocessedMaterials What reprocessing it yields.
 * @property {Array<{section: string, reason: string}>} unsupportedSections Each section that cannot be
 *   answered, and why.
 */

/** Tables this service reads. */
export const INDUSTRY_TABLES = Object.freeze([ "types", "blueprints", "typeMaterials" ]);

/**
 * The activity whose recipe is returned in full.
 *
 * The others - copying, invention, research - are reported by name so a caller
 * knows they exist without this route growing five shapes at once.
 */
export const PRIMARY_ACTIVITY = "manufacturing";

/**
 * Separates exact-build manufacturing inputs from reprocessing outputs for an
 * SDE type.
 */
export class CjsToolIndustry
{

    #source = null;

    #productIndex = null;

    #localisation = null;

    /**
     * `localisation` names types on a source that carries no English of its own.
     *
     * @param {CjsToolSdeSource} source The open exact-build SDE source to read.
     * @param {object} [options={}] Optional collaborators.
     * @param {CjsToolLocalisation|null} [options.localisation=null] English names by
     *   identity for a source without English of its own.
     */
    constructor(source, { localisation = null } = {})
    {
        this.#source = source;
        this.#productIndex = null;
        this.#localisation = localisation;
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
     * The public industry join for one type.
     *
     * Returns null when the type does not exist. A type that exists but has no
     * blueprint is not null: it answers with `blueprint: null` and says so in
     * `unsupportedSections`, because "cannot be built" is a real answer and
     * differs from "no such type".
     *
     * @param {number|string} typeID The type to join.
     * @param {object} [options={}] Join options.
     * @param {string|null} [options.language=null] Preferred language for names.
     * @returns {Promise<CjsToolIndustryAnswer|null>} The identity, `type`, `blueprint`,
     *   `reprocessedMaterials` and `unsupportedSections`; null when the type does
     *   not exist.
     */
    async Type(typeID, options = {})
    {
        const id = Number(typeID);
        const language = options.language ?? null;
        const type = await this.#Row("types", id);

        if (!type) return null;

        const unsupported = [];
        const blueprint = await this.#Blueprint(id, language, unsupported);
        const reprocessed = await this.#Reprocessed(id, language, unsupported);

        return {
            ...this.Identity(),
            type: {
                typeID: id,
                name: await ResolveName(type, id, language, this.#localisation),
                groupID: type.groupID ?? null
            },
            blueprint,
            reprocessedMaterials: reprocessed,
            unsupportedSections: unsupported
        };
    }

    /**
     * The blueprint that produces this type, with its manufacturing recipe.
     *
     * @param {number} productTypeID The type the blueprint produces.
     * @param {string|null} language Preferred language for names.
     * @param {Array<{section: string, reason: string}>} unsupported Receives a
     *   record for a missing blueprint or manufacturing activity.
     * @returns {Promise<CjsToolIndustryBlueprint|null>} The blueprint's `typeID`, `name`,
     *   `maxProductionLimit`, `activities` and `manufacturing` recipe (null when it
     *   has none); null when no blueprint produces the type.
     */
    async #Blueprint(productTypeID, language, unsupported)
    {
        const index = await this.#ProductIndex();
        const blueprintTypeID = index.get(productTypeID);

        if (blueprintTypeID === undefined)
        {
            unsupported.push({ section: "blueprint", reason: "no-blueprint-produces-this-type" });

            return null;
        }

        const row = await this.#Row("blueprints", blueprintTypeID);
        const type = await this.#Row("types", blueprintTypeID);
        const activities = row?.activities ?? {};
        const manufacturing = activities[PRIMARY_ACTIVITY] ?? null;

        if (!manufacturing)
        {
            unsupported.push({ section: "manufacturing", reason: "blueprint-has-no-manufacturing-activity" });
        }

        return {
            typeID: blueprintTypeID,
            name: type ? await ResolveName(type, blueprintTypeID, language, this.#localisation) : null,
            maxProductionLimit: row?.maxProductionLimit ?? null,
            // Named so a caller can see that invention or research exist here
            // without this response trying to describe all of them.
            activities: Object.keys(activities).sort(),
            manufacturing: manufacturing
                ? {
                    time: manufacturing.time ?? null,
                    materials: await this.#Items(manufacturing.materials, language),
                    products: await this.#Items(manufacturing.products, language),
                    skills: await this.#Skills(manufacturing.skills, language)
                }
                : null
        };
    }

    /**
     * What reprocessing this type yields.
     *
     * @param {number} typeID The type being reprocessed.
     * @param {string|null} language Preferred language for names.
     * @param {Array<{section: string, reason: string}>} unsupported Receives a
     *   record when the type has no material composition.
     * @returns {Promise<Array<CjsToolIndustryItem>>} The named materials; empty when the type has
     *   no `typeMaterials` row.
     */
    async #Reprocessed(typeID, language, unsupported)
    {
        const row = await this.#Row("typeMaterials", typeID);

        if (!row)
        {
            unsupported.push({ section: "reprocessedMaterials", reason: "type-has-no-material-composition" });

            return [];
        }

        return this.#Items(row.materials, language);
    }

    /**
     * Names a list of `{typeID|materialTypeID, quantity}` entries.
     *
     * Two key spellings because the SDE uses `typeID` in blueprint recipes
     * and `materialTypeID` in `typeMaterials`, for the same idea.
     *
     * An entry with no numeric type is skipped.
     *
     * @param {Array<Object<string, JsonValue>>|undefined} entries Entries carrying `typeID` or
     *   `materialTypeID`, `quantity`, and for invention products `probability`.
     * @param {string|null} language Preferred language for names.
     * @returns {Promise<Array<CjsToolIndustryItem>>}
     *   One named item per entry.
     */
    async #Items(entries, language)
    {
        const list = [];

        for (const entry of entries ?? [])
        {
            const typeID = Number(entry.typeID ?? entry.materialTypeID);

            if (!Number.isFinite(typeID)) continue;

            const type = await this.#Row("types", typeID);
            const item = {
                typeID,
                name: type ? await ResolveName(type, typeID, language, this.#localisation) : null,
                quantity: entry.quantity ?? null
            };

            // Only invention products carry a probability; keeping the key off
            // the others avoids implying a certainty value of 1 that the SDE
            // never states.
            if (entry.probability !== undefined) item.probability = entry.probability;

            list.push(item);
        }

        return list;
    }

    /**
     * The skills an activity requires, at the level it requires them.
     *
     * @param {Array<{typeID: number, level: number}>|undefined} entries The activity's
     *   skill requirements.
     * @param {string|null} language Preferred language for names.
     * @returns {Promise<Array<CjsToolIndustrySkill>>}
     *   One named skill per entry with a numeric type.
     */
    async #Skills(entries, language)
    {
        const list = [];

        for (const entry of entries ?? [])
        {
            const typeID = Number(entry.typeID);

            if (!Number.isFinite(typeID)) continue;

            const type = await this.#Row("types", typeID);

            list.push({
                typeID,
                name: type ? await ResolveName(type, typeID, language, this.#localisation) : null,
                level: entry.level ?? null
            });
        }

        return list;
    }

    /**
     * Product type to blueprint type, built once per open build.
     *
     * @returns {Promise<Map<number, number>>} Blueprint type ID by product type ID,
     *   the lowest blueprint ID winning.
     */
    async #ProductIndex()
    {
        if (this.#productIndex) return this.#productIndex;

        const table = this.#source.Table("blueprints");
        const index = new Map();
        let offset = 0;

        for (;;)
        {
            const page = await table.List({ limit: 1000, offset });

            if (!page.length) break;

            for (const record of page)
            {
                const row = Payload(record);
                const blueprintTypeID = Number(row.blueprintTypeID ?? record.id);

                for (const activity of Object.values(row.activities ?? {}))
                {
                    for (const product of activity.products ?? [])
                    {
                        const productTypeID = Number(product.typeID);

                        // First blueprint wins. A product with two blueprints is
                        // not something the current sources contain, and picking
                        // the lowest id keeps the answer stable if one appears.
                        if (!Number.isFinite(productTypeID)) continue;

                        const existing = index.get(productTypeID);

                        if (existing === undefined || blueprintTypeID < existing)
                        {
                            index.set(productTypeID, blueprintTypeID);
                        }
                    }
                }
            }

            offset += page.length;
        }

        this.#productIndex = index;

        return index;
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
