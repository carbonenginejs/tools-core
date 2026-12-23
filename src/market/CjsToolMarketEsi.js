/**
 * The regional order book from ESI, and what a type has been trading at.
 *
 * ## Why the name ends in `Esi`
 *
 * Because "market" is two different things in this package and they must not
 * share a name. The static export carries `marketGroups` and a `marketGroupID`
 * on every type — the browse TREE, offline, versioned with a build, and already
 * read by `CjsToolWeaponBuilder`. This is the other one: live prices from a
 * network service, with expiry, paging and upstream failure.
 *
 * A bare `CjsToolMarket` would have claimed the family name for one of the two,
 * and the offline half is the one a future `CjsToolMarketGroups` will want to
 * sit beside. `CjsTool + family + role + specialization` is the package's own
 * rule, so the source goes last: the family is Market and ESI is which market
 * this is, exactly as `CjsToolShaderBuilderWebgl` is which shader builder.
 *
 * A market question is a question about EVE, not about whichever tool is
 * asking it, so it belongs here rather than in a consumer. It was written
 * downstream first, which is the usual way round: somebody needs a price
 * before anybody needs a market layer.
 *
 * The cost of leaving it there is what settled it. Anything that prices a
 * BUNDLE of types — a fitting, a set of components, a build — is the same
 * question with a shopping list in front of it, and cannot be written here
 * while the order book lives somewhere else.
 *
 * ## What this owns, and what it does not
 *
 * It owns the ESI-facing half: paging, the wire shape, resolving the ids in an
 * order to names, and honouring how long ESI says its own answer stays true.
 * It does not own presentation, sorting, chart geometry, or what a consumer
 * decides to do while it waits.
 *
 * ## Two things about the wire that are easy to get wrong
 *
 * **An order book is PAGED.** `/markets/{region}/orders` answers a thousand
 * rows at a time and puts the count in `x-pages`; reading page one and stopping
 * is a plausible-looking answer that silently omits the rest of the book. A
 * popular type in The Forge is several pages.
 *
 * **`issued` plus `duration` is when an order EXPIRES**, and duration is in
 * days. Neither number means anything alone, and the pair is what a reader
 * actually wants to see.
 *
 * ## Freshness is ESI's to decide
 *
 * Every market response carries `expires`. Re-asking sooner cannot produce a
 * newer answer — the same cached document comes back — so this holds each
 * answer until then and hands concurrent callers the one in flight. That is
 * also what makes it safe for a costing to price forty components: the parts
 * repeat across designs, and forty lookups become however many distinct types
 * there are.
 */

/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * The parts of a `CjsToolPublicEsi.Read` answer the market reads.
 *
 * @typedef {object} CjsToolMarketEsiAnswer
 * @property {JsonValue} body The decoded response body.
 * @property {Headers} headers The response headers, read for `expires` and `x-pages`.
 */

/**
 * The ESI client the market reads through: `CjsToolPublicEsi`, or anything with the same `Read`.
 *
 * @typedef {object} CjsToolMarketEsiClient
 * @property {function(string): Promise<CjsToolMarketEsiAnswer>} Read Reads one ESI path, with its headers.
 * @property {function(string, JsonValue): Promise<JsonValue>} [Post] POSTs a JSON body to one ESI path and
 *   resolves to the decoded answer; when present it names the stations and systems of a book.
 */

/**
 * One order of a regional book, read from an ESI order row.
 *
 * @typedef {object} CjsToolMarketOrder
 * @property {number} orderID The order's ID.
 * @property {number} typeID The type traded.
 * @property {string} side `buy` or `sell`.
 * @property {number} price The price per unit.
 * @property {number} volumeRemain The units still offered.
 * @property {number} volumeTotal The units first offered.
 * @property {number} minVolume The smallest fill accepted.
 * @property {string} range How far the order reaches, as ESI states it.
 * @property {string} issued When the order was issued, as ESI sent it.
 * @property {string|null} expiresAt When it expires, from `issued` and its duration; null when `issued`
 *   cannot be read.
 * @property {number} locationID The station or structure.
 * @property {string|null} locationName Its name, or null when unknown.
 * @property {number} systemID The solar system.
 * @property {string|null} systemName Its name, or null when unknown.
 */

/**
 * One day of a type's regional history.
 *
 * @typedef {object} CjsToolMarketHistoryDay
 * @property {string} date The day, as ESI sent it.
 * @property {number} average The average price.
 * @property {number} high The highest price.
 * @property {number} low The lowest price.
 * @property {number} orderCount The orders that day.
 * @property {number} volume The units traded.
 */

/** How long an answer with no `expires` header is held. ESI always sends one. */
const FALLBACK_TTL_MS = 5 * 60 * 1000;

/** Answers held at once, oldest evicted. A region times a type is unbounded. */
const MAX_ENTRIES = 256;

/** Rows per page, which is ESI's own limit rather than a choice. */
const PAGE_SIZE = 1000;

/** More pages than any real order book, so a broken `x-pages` cannot spin. */
const MAX_PAGES = 40;

/**
 * Reads bounded, paginated regional market orders and attaches exact observed
 * provenance.
 */
export class CjsToolMarketEsi
{

    #esi = null;

    #now = null;

    #entries = null;

    #names = null;

    /**
     * Starts with no answer held and no name known; the first read fetches them.
     *
     * @param {object} options
     * @param {CjsToolMarketEsiClient} options.esi - anything with `Read(path)`; see CjsToolPublicEsi
     * @param {function(): number} [options.now] - clock, for tests
     * @throws {TypeError} When `esi` has no `Read` method.
     */
    constructor({ esi, now = () => Date.now() } = {})
    {
        if (!esi || typeof esi.Read !== "function")
        {
            throw new TypeError("The market requires an ESI client with Read()");
        }

        this.#esi = esi;
        this.#now = now;
        this.#entries = new Map();
        this.#names = new Map();
    }

    /**
     * Every order for one type in one region, buy and sell.
     *
     * Every page of the book is read, up to 40. The answer is held until ESI's
     * `expires`, and concurrent callers share one read.
     *
     * @param {object} options
     * @param {number|string} options.regionID - the region whose book is read
     * @param {number|string} options.typeID - the type traded
     * @returns {Promise<{regionID: number, typeID: number, orders: Array<CjsToolMarketOrder>, observedAt: string, expiresAt: string}>}
     *     the orders, with when they were read and when ESI says they expire
     * @throws {TypeError} When either ID is not a positive integer.
     */
    async Orders({ regionID, typeID })
    {
        const region = Numeric(regionID, "region id");
        const type = Numeric(typeID, "type id");

        return this.#Held(`orders:${region}:${type}`, () => this.#ReadOrders(region, type));
    }

    /**
     * Daily history for one type in one region.
     *
     * A different question from the book: what it HAS traded at, rather than
     * what somebody is asking today. ESI recomputes it once a day, which is why
     * its `expires` is hours out rather than minutes.
     *
     * @param {object} options
     * @param {number|string} options.regionID - the region whose history is read
     * @param {number|string} options.typeID - the type traded
     * @returns {Promise<{regionID: number, typeID: number, history: Array<CjsToolMarketHistoryDay>, observedAt: string, expiresAt: string}>}
     *     one entry per day (`date`, `average`, `high`, `low`, `orderCount`,
     *     `volume`), with when it was read and when ESI says it expires
     * @throws {TypeError} When either ID is not a positive integer.
     */
    async History({ regionID, typeID })
    {
        const region = Numeric(regionID, "region id");
        const type = Numeric(typeID, "type id");

        return this.#Held(`history:${region}:${type}`, () => this.#ReadHistory(region, type));
    }

    /**
     * What is being held, for a service that wants to say.
     *
     * @returns {{entries: number, names: number}} The held answers and the held
     *     location names.
     */
    Stats()
    {
        return { entries: this.#entries.size, names: this.#names.size };
    }

    /**
     * Collects bounded order-book pages, resolves locations, and records
     * observation and expiry times.
     *
     * @param {number} regionID - the region whose book is read
     * @param {number} typeID - the type traded
     * @returns {Promise<{regionID: number, typeID: number, orders: Array<CjsToolMarketOrder>, observedAt: string, expiresAt: string}>}
     *     the orders, with when they were read and when they expire
     */
    async #ReadOrders(regionID, typeID)
    {
        const rows = [];
        let expiresAt = null;
        let pages = 1;

        for (let page = 1; page <= Math.min(pages, MAX_PAGES); page++)
        {
            const answer = await this.#esi.Read(
                `/markets/${regionID}/orders?order_type=all&type_id=${typeID}&page=${page}`
            );

            expiresAt ??= this.#Expiry(answer.headers);
            pages = Number(answer.headers?.get?.("x-pages")) || pages;
            rows.push(...(Array.isArray(answer.body) ? answer.body : []));

            // A short page is the last page whatever the header claimed. ESI
            // has been known to report a page count for the whole region rather
            // than for the filtered query.
            if (!Array.isArray(answer.body) || answer.body.length < PAGE_SIZE) break;
        }

        const names = await this.#Resolve(rows);

        return {
            regionID,
            typeID,
            orders: rows.map(row => this.#Order(row, names)),
            observedAt: new Date(this.#now()).toISOString(),
            expiresAt: new Date(expiresAt ?? this.#now() + FALLBACK_TTL_MS).toISOString(),
        };
    }

    /**
     * Projects regional price-history rows with stable field names and cache
     * provenance.
     *
     * @param {number} regionID - the region whose history is read
     * @param {number} typeID - the type traded
     * @returns {Promise<{regionID: number, typeID: number, history: Array<CjsToolMarketHistoryDay>, observedAt: string, expiresAt: string}>}
     *     the daily rows, with when they were read and when they expire
     */
    async #ReadHistory(regionID, typeID)
    {
        const answer = await this.#esi.Read(`/markets/${regionID}/history?type_id=${typeID}`);
        const rows = Array.isArray(answer.body) ? answer.body : [];

        return {
            regionID,
            typeID,
            history: rows.map(row => ({
                date: row.date,
                average: row.average,
                high: row.highest,
                low: row.lowest,
                orderCount: row.order_count,
                volume: row.volume,
            })),
            observedAt: new Date(this.#now()).toISOString(),
            expiresAt: new Date(this.#Expiry(answer.headers) ?? this.#now() + FALLBACK_TTL_MS).toISOString(),
        };
    }

    /**
     * One wire row as a record, with the pair of fields that mean an expiry.
     *
     * @param {Object<string, JsonValue>} row - one ESI order row
     * @param {Map<number, string>} names - location and system names by ID
     * @returns {CjsToolMarketOrder} the order with `side`, its computed `expiresAt`, and the
     *     location and system names, null where unknown
     */
    #Order(row, names)
    {
        const issued = Date.parse(row.issued);

        return {
            orderID: row.order_id,
            typeID: row.type_id,
            // `side`, not `is_buy_order`. A boolean named for one of its two
            // answers reads as a flag, and a caller that forgets to negate it
            // counts every buy order as a sale.
            side: row.is_buy_order ? "buy" : "sell",
            price: row.price,
            volumeRemain: row.volume_remain,
            volumeTotal: row.volume_total,
            minVolume: row.min_volume,
            range: row.range,
            issued: row.issued,
            expiresAt: Number.isFinite(issued)
                ? new Date(issued + row.duration * 24 * 60 * 60 * 1000).toISOString()
                : null,
            locationID: row.location_id,
            locationName: names.get(row.location_id) ?? null,
            systemID: row.system_id,
            systemName: names.get(row.system_id) ?? null,
        };
    }

    /**
     * Names for the stations and systems in a book.
     *
     * Kept for the life of the process rather than with the orders: a station's
     * name is effectively permanent, and the same handful of hubs appear in
     * every book anybody asks for.
     *
     * Structures — player-owned, id above a trillion — are not public and are
     * left unnamed rather than failing the whole read for them.
     *
     * @param {Array<Object<string, JsonValue>>} rows - ESI order rows, read for `location_id` and
     *     `system_id`
     * @returns {Promise<Map<number, string>>} every name known so far, by ID
     */
    async #Resolve(rows)
    {
        const wanted = new Set();

        for (const row of rows)
        {
            for (const id of [ row.location_id, row.system_id ])
            {
                if (Number.isFinite(id) && id < 1e12 && !this.#names.has(id)) wanted.add(id);
            }
        }

        if (wanted.size && typeof this.#esi.Post === "function")
        {
            try
            {
                const named = await this.#esi.Post("/universe/names", [ ...wanted ]);

                for (const entry of Array.isArray(named) ? named : [])
                {
                    this.#names.set(entry.id, entry.name);
                }
            }
            catch
            {
                // A name is a nicety; the price is the answer. One unknown
                // station must not lose a whole order book.
            }
        }

        return this.#names;
    }

    /**
     * ESI's own `expires`, as a timestamp, or null.
     *
     * @param {Headers|undefined} headers - the response headers
     * @returns {number|null} the expiry in epoch milliseconds, or null when the
     *     header is absent, unreadable or already past
     */
    #Expiry(headers)
    {
        const header = headers?.get?.("expires");
        const at = header ? Date.parse(header) : Number.NaN;

        // A past expiry is a clock disagreement, not an instruction to re-ask
        // on every request.
        return Number.isFinite(at) && at > this.#now() ? at : null;
    }

    /**
     * Held until ESI says it has expired, with concurrent callers sharing one read.
     *
     * A failed read is not held, so the next caller tries again.
     *
     * @param {string} key - the answer's cache key
     * @param {function(): Promise<{expiresAt: string}>} read - produces a fresh answer
     * @returns {Promise<{expiresAt: string}>} the held or freshly read answer
     */
    async #Held(key, read)
    {
        const held = this.#entries.get(key);

        if (held?.pending) return held.pending;
        if (held && Date.parse(held.value.expiresAt) > this.#now()) return held.value;

        const pending = read();

        this.#entries.set(key, { pending });

        try
        {
            const value = await pending;

            this.#entries.set(key, { value });
            this.#Trim();

            return value;
        }
        catch (error)
        {
            // Not cached: the next caller should get a real attempt rather than
            // inheriting somebody else's network problem until it expires.
            this.#entries.delete(key);
            throw error;
        }
    }

    /**
     * Evicts the oldest held observations until the bounded cache is within
     * capacity.
     */
    #Trim()
    {
        while (this.#entries.size > MAX_ENTRIES)
        {
            const oldest = this.#entries.keys().next();

            if (oldest.done) return;

            this.#entries.delete(oldest.value);
        }
    }

}

function Numeric(value, what)
{
    const number = Number(value);

    if (!Number.isSafeInteger(number) || number <= 0) throw new TypeError(`A ${what} is required`);

    return number;
}

export default CjsToolMarketEsi;
