import { CjsToolShaderTarget } from "./CjsToolShaderTarget.js";
import { DefaultShaderTargetData } from "./defaultShaderTargets.js";
import { normalizeTargetId } from "../target/CjsToolTarget.js";

/** Immutable registry of audited compiled-shader targets. */
export class CjsToolShaderTargetRegistry
{

    #targets = null;

    /**
     * Builds an immutable-by-contract lookup of unique shader target
     * definitions.
     *
     * @param {Iterable<CjsToolShaderTarget|object>} [targets=DefaultShaderTargetData] Shader targets or their
     * definitions.
     * @throws {TypeError} When a definition is invalid or an identifier repeats.
     */
    constructor(targets = DefaultShaderTargetData)
    {
        this.#targets = new Map();

        for (const value of targets)
        {
            const target = CjsToolShaderTarget.from(value);

            if (this.#targets.has(target.id))
            {
                throw new TypeError(`Duplicate shader target: ${target.id}`);
            }

            this.#targets.set(target.id, target);
        }

        Object.freeze(this);
    }

    /**
     * Returns a required target definition or throws a coded not-found error.
     *
     * @param {string} value Shader target identifier.
     * @returns {CjsToolShaderTarget} The shader target.
     * @throws {TypeError} When the identifier is invalid.
     * @throws {Error} When no shader target has the identifier; the error carries `statusCode` 404.
     */
    Get(value)
    {
        const id = normalizeTargetId(value);
        const target = this.#targets.get(id);

        if (!target)
        {
            const error = new Error(`Shader target not found: ${id}`);

            error.statusCode = 404;
            throw error;
        }

        return target;
    }

    /**
     * Finds the definition matching a tool target and normalized output profile.
     *
     * @param {string} target Public game target identifier.
     * @param {string} outputProfile Compiled output profile; matched case-insensitively.
     * @returns {?CjsToolShaderTarget} The matching shader target, or null.
     * @throws {TypeError} When the target identifier is invalid.
     */
    Find(target, outputProfile)
    {
        const targetId = normalizeTargetId(target);
        const profile = String(outputProfile ?? "").trim().toLowerCase();

        return this.List().find((entry) =>
            entry.target === targetId && entry.outputProfile === profile) ?? null;
    }

    /**
     * Returns a frozen snapshot of every registered target definition.
     *
     * @returns {readonly CjsToolShaderTarget[]} The shader targets, in declaration order.
     */
    List()
    {
        return Object.freeze([...this.#targets.values()]);
    }

}
