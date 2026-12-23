import { CjsToolTarget, normalizeTargetId } from "./CjsToolTarget.js";
import { DefaultTargetData } from "./defaultTargets.js";
import { normalizeGame, normalizeProviderId } from "../indexing/CjsToolIndexTargetProfile.js";

/** Immutable registry for short public target aliases. */
export class CjsToolTargetRegistry
{

    #targets = null;

    /**
     * Creates a target profile target registry from caller-supplied
     * configuration. The first target becomes `defaultTarget`.
     *
     * @param {Iterable<CjsToolTarget|object>} [targets=DefaultTargetData] Targets or target configurations,
     * in declaration order.
     * @throws {TypeError} When a target is invalid or repeated, or there are none.
     */
    constructor(targets = DefaultTargetData)
    {
        this.#targets = new Map();

        for (const value of targets)
        {
            const target = CjsToolTarget.from(value);

            if (this.#targets.has(target.id))
            {
                throw new TypeError(`Duplicate target: ${target.id}`);
            }

            this.#targets.set(target.id, target);
        }

        if (!this.#targets.size)
        {
            throw new TypeError("Target registry requires at least one target");
        }

        this.defaultTarget = this.#targets.keys().next().value;
        Object.freeze(this);
    }

    /**
     * Returns the registered item for one canonical identifier.
     *
     * @param {string} [value=this.defaultTarget] Target identifier.
     * @returns {CjsToolTarget} The registered target.
     * @throws {TypeError} When the identifier is invalid.
     * @throws {Error} When no target has the identifier; the error carries `statusCode` 404.
     */
    Get(value = this.defaultTarget)
    {
        const id = normalizeTargetId(value);
        const target = this.#targets.get(id);

        if (!target)
        {
            const error = new Error(`Target not found: ${id}`);

            error.statusCode = 404;
            throw error;
        }

        return target;
    }

    /**
     * Resolves an alias or identifier to one registered canonical target.
     * `game` and `provider` only check the resolved target; they never select one.
     *
     * @param {object} [options={}] Target selection.
     * @param {string} options.target Target identifier.
     * @param {string} [options.game] Game the target must use.
     * @param {string} [options.provider] Provider the target must use.
     * @returns {CjsToolTarget} The registered target.
     * @throws {TypeError} When `target` is missing or invalid.
     * @throws {Error} When no target matches, or its game or provider differs.
     */
    Resolve({ target, game, provider } = {})
    {
        if (target === undefined || target === null)
        {
            throw new TypeError("Target resolution requires target; game and provider are metadata only");
        }

        const resolved = this.Get(target);

        if (game !== undefined && normalizeGame(game) !== resolved.game)
        {
            throw new Error(`Target ${resolved.id} does not use game ${game}`);
        }

        if (provider !== undefined && normalizeProviderId(provider) !== resolved.provider)
        {
            throw new Error(`Target ${resolved.id} does not use provider ${provider}`);
        }

        return resolved;
    }

    /**
     * Returns one required target library or throws a descriptive configuration
     * error.
     *
     * @param {string|CjsToolTarget|object} target Target identifier, target, or target configuration.
     * @param {string} library Library name the target must support.
     * @returns {CjsToolTarget} The target, which supports the library.
     * @throws {Error} When the target does not support the library, or is not registered.
     */
    RequireLibrary(target, library)
    {
        const resolved = typeof target === "string" ? this.Get(target) : CjsToolTarget.from(target);

        if (!resolved.SupportsLibrary(library))
        {
            throw new Error(`${library} library builder does not support target ${resolved.id}`);
        }

        return resolved;
    }

    /**
     * Requires a public data topic audited for one target.
     *
     * @param {string|CjsToolTarget|object} target Target identifier, target, or target configuration.
     * @param {string} topic Topic name the target must advertise.
     * @returns {CjsToolTarget} The target, which advertises the topic.
     * @throws {Error} When the topic is not available for the target; the error carries `statusCode` 404.
     */
    RequireTopic(target, topic)
    {
        const resolved = typeof target === "string" ? this.Get(target) : CjsToolTarget.from(target);

        if (!resolved.SupportsTopic(topic))
        {
            const error = new Error(`Topic ${topic} is not available for target ${resolved.id}`);

            error.statusCode = 404;
            throw error;
        }

        return resolved;
    }

    /**
     * Resolves the target that actually supplies an advertised topic; both the
     * requested and the supplying target must advertise it.
     *
     * @param {string|CjsToolTarget|object} target Target identifier, target, or target configuration.
     * @param {string} topic Topic name.
     * @returns {CjsToolTarget} The registered target that supplies the topic.
     * @throws {Error} When either target does not advertise the topic; the error carries `statusCode` 404.
     */
    ResolveTopicSource(target, topic)
    {
        const requested = this.RequireTopic(target, topic);

        return this.RequireTopic(requested.ResolveTopicSource(topic), topic);
    }

    /**
     * Returns registered items in deterministic declaration order.
     *
     * @returns {readonly CjsToolTarget[]} Frozen list of the registered targets.
     */
    List()
    {
        return Object.freeze([...this.#targets.values()]);
    }

}
