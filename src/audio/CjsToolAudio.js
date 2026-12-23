import { CjsToolAudioBuilder } from "./CjsToolAudioBuilder.js";
import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";
import * as utils from "../utils.js";

/** @typedef {import("../target/CjsToolTarget.js").CjsToolTarget} CjsToolTarget */
/** @typedef {import("./CjsToolAudioSource.js").CjsAudioLibraryDocument} CjsAudioLibraryDocument */

/**
 * Front-facing audio-library build tool: every build names an audio-capable
 * target and an exact source build. `CjsToolAudioBuilder` accepts unscoped
 * synthetic and intermediate values.
 */
export class CjsToolAudio
{

    #targets = null;

    /**
     * Binds audio-library operations to the registry that resolves exact target
     * builds.
     *
     * @param {object} [options={}] Facade options.
     * @param {CjsToolTargetRegistry} [options.targets=new CjsToolTargetRegistry()] Registry that resolves targets.
     * @throws {TypeError} When `targets` is not a `CjsToolTargetRegistry`.
     */
    constructor({ targets = new CjsToolTargetRegistry() } = {})
    {
        if (!(targets instanceof CjsToolTargetRegistry))
        {
            throw new TypeError("CjsToolAudio targets must be a CjsToolTargetRegistry");
        }

        this.#targets = targets;
        Object.freeze(this);
    }

    /**
     * Resolves and verifies one target supported by the audio builder.
     *
     * @param {object} [options={}] Target selection.
     * @param {string} options.target Target identifier.
     * @param {string} [options.game] Game the target must use.
     * @param {string} [options.provider] Provider the target must use.
     * @returns {CjsToolTarget} The resolved target, which supports the `audio` library.
     * @throws {Error} When the target does not resolve or does not support audio.
     */
    ResolveTarget({ target, game, provider } = {})
    {
        return this.#targets.RequireLibrary(this.#targets.Resolve({
            target,
            game,
            provider,
        }), "audio");
    }

    /**
     * Builds one target-specific deterministic audio library. The source
     * target is resolved and checked for audio support, and the source build
     * must be exact.
     *
     * @param {object} [options={}] Every `CjsToolAudioBuilder.build` option, plus the source identity below.
     * @param {string} options.sourceTarget Target the library comes from.
     * @param {string} [options.sourceGame] Game the target must use.
     * @param {string} [options.sourceProvider] Provider the target must use.
     * @param {string|number} options.sourceBuild Exact build the library comes from.
     * @returns {CjsAudioLibraryDocument} The validated audio-library document.
     * @throws {Error} When the target does not resolve or does not support audio.
     * @throws {TypeError} When the source build is not exact.
     */
    Build(options = {})
    {
        const target = this.ResolveTarget({
            target: options.sourceTarget,
            game: options.sourceGame,
            provider: options.sourceProvider,
        });
        const sourceBuild = utils.normalizeExactBuild(options.sourceBuild, {
            message: `CjsToolAudio requires an exact source build: ${options.sourceBuild}`,
        });

        return CjsToolAudioBuilder.build({
            ...options,
            sourceTarget: target.id,
            sourceGame: target.game,
            sourceProvider: target.provider,
            sourceBuild,
        }, { targets: this.#targets });
    }

    /**
     * Runs a one-shot library build through a facade with the default target
     * registry.
     *
     * @param {object} [options={}] Build options, as `Build` takes them.
     * @returns {CjsAudioLibraryDocument} The validated audio-library document.
     */
    static build(options = {})
    {
        return new this().Build(options);
    }

}
