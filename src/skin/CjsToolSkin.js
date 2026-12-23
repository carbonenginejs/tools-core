import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";
import * as utils from "../utils.js";
import { CJS_SKIN_TABLES, CjsToolSkinBuilder } from "./CjsToolSkinBuilder.js";
import { CJS_SKINR_TABLES, CjsToolSkinrBuilder } from "./CjsToolSkinrBuilder.js";

/** @typedef {import("../target/CjsToolTarget.js").CjsToolTarget} CjsToolTarget */
/** @typedef {import("../sde/CjsToolSdeRepository.js").CjsToolSdeSource} CjsToolSdeSource */

const SkinTables = Object.freeze([ ...new Set([
    ...CJS_SKIN_TABLES,
    ...CJS_SKINR_TABLES,
]) ]);

/** Front-facing exact-build builders for offline SKIN and SKINR libraries. */
export class CjsToolSkin
{

    #targets = null;

    /**
     * Binds offline SKIN and SKINR builds to the registry of supported exact
     * targets.
     *
     * @param {object} [options={}] Facade options.
     * @param {CjsToolTargetRegistry} [options.targets=new CjsToolTargetRegistry()] Registry that resolves targets.
     * @throws {TypeError} When `targets` is not a `CjsToolTargetRegistry`.
     */
    constructor({ targets = new CjsToolTargetRegistry() } = {})
    {
        if (!(targets instanceof CjsToolTargetRegistry))
        {
            throw new TypeError("CjsToolSkin targets must be a CjsToolTargetRegistry");
        }

        this.#targets = targets;
        Object.freeze(this);
    }

    /**
     * Resolves and verifies one target supported by both skin builders.
     *
     * @param {object} [options={}] Target selection.
     * @param {string} options.target Target identifier.
     * @param {string} [options.game] Game the target must use.
     * @param {string} [options.provider] Provider the target must use.
     * @returns {CjsToolTarget} The resolved target, which supports the `skin` and `skinr` libraries.
     * @throws {Error} When the target does not resolve or does not support both libraries.
     */
    ResolveTarget({ target, game, provider } = {})
    {
        const resolved = this.#targets.Resolve({ target, game, provider });

        this.#targets.RequireLibrary(resolved, "skin");
        this.#targets.RequireLibrary(resolved, "skinr");

        return resolved;
    }

    /**
     * Builds the developer-authored SKIN library from already-loaded tables.
     *
     * @param {object} [options={}] Build inputs.
     * @param {object} [options.tables] Loaded SDE tables by name; the options themselves when absent.
     * @param {string} options.sourceTarget Target the tables come from.
     * @param {string} [options.sourceGame] Game the target must use.
     * @param {string} [options.sourceProvider] Provider the target must use.
     * @param {string|number} options.sourceBuild Exact build the tables come from.
     * @returns {object} The `carbonenginejs.skinLibrary` document.
     * @throws {TypeError} When the source build is not exact, or a table is malformed.
     * @throws {Error} When the target does not support both libraries, or a join is missing a record.
     */
    BuildSkin(options = {})
    {
        return CjsToolSkinBuilder.build(this.#NormalizeOptions(options));
    }

    /**
     * Builds the player-authored SKINR library from already-loaded tables.
     *
     * @param {object} [options={}] Build inputs.
     * @param {object} [options.tables] Loaded SDE tables by name; the options themselves when absent.
     * @param {string} options.sourceTarget Target the tables come from.
     * @param {string} [options.sourceGame] Game the target must use.
     * @param {string} [options.sourceProvider] Provider the target must use.
     * @param {string|number} options.sourceBuild Exact build the tables come from.
     * @returns {object} The `carbonenginejs.skinrLibrary` document.
     * @throws {TypeError} When the source build is not exact, or a table is malformed.
     * @throws {Error} When the target does not support both libraries, or a join is missing a record.
     */
    BuildSkinr(options = {})
    {
        return CjsToolSkinrBuilder.build(this.#NormalizeOptions(options));
    }

    /**
     * Loads required tables once and builds both exact-source libraries.
     *
     * @param {CjsToolSdeSource} source Exact-build SDE source with `LoadTables(names)` and its `target`, `game`,
     * `provider` and `build`.
     * @returns {Promise<Readonly<{skin: object, skinr: object}>>} The SKIN and SKINR library documents.
     * @throws {TypeError} When the source has no `LoadTables`.
     */
    async BuildAllFromSource(source)
    {
        if (!source || typeof source.LoadTables !== "function")
        {
            throw new TypeError("SKIN source must provide LoadTables(names)");
        }

        const tables = await source.LoadTables(SkinTables);
        const options = {
            tables,
            sourceTarget: source.target,
            sourceGame: source.game,
            sourceProvider: source.provider,
            sourceBuild: source.build,
        };

        return Object.freeze({
            skin: this.BuildSkin(options),
            skinr: this.BuildSkinr(options),
        });
    }

    /**
     * Runs a one-shot developer-authored SKIN library build with default
     * services.
     *
     * @param {object} [options={}] Build inputs, as `BuildSkin` takes them.
     * @returns {object} The `carbonenginejs.skinLibrary` document.
     */
    static buildSkin(options = {})
    {
        return new this().BuildSkin(options);
    }

    /**
     * Runs a one-shot SKINR component library build with default services.
     *
     * @param {object} [options={}] Build inputs, as `BuildSkinr` takes them.
     * @returns {object} The `carbonenginejs.skinrLibrary` document.
     */
    static buildSkinr(options = {})
    {
        return new this().BuildSkinr(options);
    }

    /**
     * Loads the required tables from one source and produces both skin-library
     * families.
     *
     * @param {CjsToolSdeSource} source Exact-build SDE source, as `BuildAllFromSource` takes it.
     * @returns {Promise<Readonly<{skin: object, skinr: object}>>} The SKIN and SKINR library documents.
     */
    static buildAllFromSource(source)
    {
        return new this().BuildAllFromSource(source);
    }

    /**
     * Resolves target metadata and validates the exact source identity supplied
     * to a library build.
     *
     * @param {object} options Build inputs with `sourceTarget`, `sourceGame`, `sourceProvider` and `sourceBuild`.
     * @returns {object} A copy of the options with the canonical target identity and exact build.
     * @throws {TypeError} When the source build is not exact.
     * @throws {Error} When the target does not resolve or does not support both libraries.
     */
    #NormalizeOptions(options)
    {
        const target = this.ResolveTarget({
            target: options.sourceTarget,
            game: options.sourceGame,
            provider: options.sourceProvider,
        });
        const sourceBuild = utils.normalizeExactBuild(options.sourceBuild, {
            message: `CjsToolSkin requires an exact source build: ${options.sourceBuild}`,
        });

        return {
            ...options,
            sourceTarget: target.id,
            sourceGame: target.game,
            sourceProvider: target.provider,
            sourceBuild,
        };
    }

}
