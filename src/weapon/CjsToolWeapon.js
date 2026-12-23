import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";
import * as utils from "../utils.js";
import { CJS_WEAPON_TABLES, CjsToolWeaponBuilder } from "./CjsToolWeaponBuilder.js";

/** @typedef {import("../target/CjsToolTarget.js").CjsToolTarget} CjsToolTarget */
/** @typedef {import("../sde/CjsToolSdeRepository.js").CjsToolSdeSource} CjsToolSdeSource */
/** @typedef {import("./CjsToolWeaponBuilder.js").CjsToolWeaponLibrary} CjsToolWeaponLibrary */

/** Front-facing exact-build builder for the offline weapon library. */
export class CjsToolWeapon
{

    #targets = null;

    /**
     * Binds offline weapon builds to the registry of targets that support the
     * library.
     *
     * @param {object} [options={}] Facade options.
     * @param {CjsToolTargetRegistry} [options.targets=new CjsToolTargetRegistry()] Registry that resolves targets.
     * @throws {TypeError} When `targets` is not a `CjsToolTargetRegistry`.
     */
    constructor({ targets = new CjsToolTargetRegistry() } = {})
    {
        if (!(targets instanceof CjsToolTargetRegistry))
        {
            throw new TypeError("CjsToolWeapon targets must be a CjsToolTargetRegistry");
        }

        this.#targets = targets;
        Object.freeze(this);
    }

    /**
     * Resolves target metadata and requires that the selected target supports
     * weapon artifacts.
     *
     * @param {object} [options={}] Target selection.
     * @param {string} options.target Target identifier.
     * @param {string} [options.game] Game the target must use.
     * @param {string} [options.provider] Provider the target must use.
     * @returns {CjsToolTarget} The resolved target, which supports the `weapons` library.
     * @throws {Error} When the target does not resolve or does not support weapons.
     */
    ResolveTarget({ target, game, provider } = {})
    {
        const resolved = this.#targets.Resolve({ target, game, provider });

        this.#targets.RequireLibrary(resolved, "weapons");

        return resolved;
    }

    /**
     * Validates source identity and delegates deterministic weapon-library
     * construction to the table builder.
     *
     * @param {object} [options={}] Build inputs.
     * @param {object} [options.tables] Loaded SDE tables by name; the options themselves when absent.
     * @param {string} options.sourceTarget Target the tables come from.
     * @param {string} [options.sourceGame] Game the target must use.
     * @param {string} [options.sourceProvider] Provider the target must use.
     * @param {string|number} options.sourceBuild Exact build the tables come from.
     * @returns {CjsToolWeaponLibrary} The `carbonenginejs.weaponLibrary` document.
     * @throws {TypeError} When the source build is not exact, or a table is malformed.
     * @throws {Error} When the target does not support weapons, or the tables are inconsistent.
     */
    Build(options = {})
    {
        const target = this.ResolveTarget({
            target: options.sourceTarget,
            game: options.sourceGame,
            provider: options.sourceProvider,
        });
        const sourceBuild = utils.normalizeExactBuild(options.sourceBuild, {
            message: `CjsToolWeapon requires an exact source build: ${options.sourceBuild}`,
        });

        return CjsToolWeaponBuilder.build({
            ...options,
            sourceTarget: target.id,
            sourceGame: target.game,
            sourceProvider: target.provider,
            sourceBuild,
        });
    }

    /**
     * Loads the required tables and builds a weapon artifact using the source's
     * exact identity.
     *
     * @param {CjsToolSdeSource} source Exact-build SDE source with `LoadTables(names)` and its `target`, `game`,
     * `provider` and `build`.
     * @returns {Promise<CjsToolWeaponLibrary>} The `carbonenginejs.weaponLibrary` document.
     * @throws {TypeError} When the source has no `LoadTables`.
     */
    async BuildFromSource(source)
    {
        if (!source || typeof source.LoadTables !== "function")
        {
            throw new TypeError("Weapon source must provide LoadTables(names)");
        }

        return this.Build({
            tables: await source.LoadTables(CJS_WEAPON_TABLES),
            sourceTarget: source.target,
            sourceGame: source.game,
            sourceProvider: source.provider,
            sourceBuild: source.build,
        });
    }

    /**
     * Runs a one-shot table-backed weapon build with default services.
     *
     * @param {object} [options={}] Build inputs, as `Build` takes them.
     * @returns {CjsToolWeaponLibrary} The `carbonenginejs.weaponLibrary` document.
     */
    static build(options = {})
    {
        return new this().Build(options);
    }

    /**
     * Runs a one-shot source-backed weapon build with default services.
     *
     * @param {CjsToolSdeSource} source Exact-build SDE source, as `BuildFromSource` takes it.
     * @returns {Promise<CjsToolWeaponLibrary>} The `carbonenginejs.weaponLibrary` document.
     */
    static buildFromSource(source)
    {
        return new this().BuildFromSource(source);
    }

}

