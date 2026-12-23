import {
    CjsAudioLibraryBuilder,
} from "@carbonenginejs/runtime/audio/library-builder";
import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";

/** @typedef {import("@carbonenginejs/runtime/audio/library").CjsAudioLibrary} CjsAudioLibrary */
/** @typedef {import("./CjsToolAudioSource.js").CjsAudioLibraryDocument} CjsAudioLibraryDocument */

const TargetRegistry = new CjsToolTargetRegistry();

/**
 * Node target-policy wrapper around the runtime-owned audio-library builder.
 *
 * Acquisition, cache, CLI, and target policy remain in tools-core. The
 * deterministic multi-source join is shared with browser applications.
 *
 * Options naming a source target, game or provider are resolved against the
 * registry and must name an audio-capable target; options naming none pass
 * through unchanged, so synthetic and intermediate builds need no target.
 * `CjsToolAudio` is the target-aware front door for callers that always have
 * one.
 */
export class CjsToolAudioBuilder extends CjsAudioLibraryBuilder
{

    /**
     * Builds one target-validated source catalog. A source target, game or
     * provider in the options is resolved to an audio-capable target first.
     *
     * @param {object} [options={}] Catalog options, as `CjsAudioLibraryBuilder.build` takes them.
     * @param {object} [context={}] Target policy.
     * @param {CjsToolTargetRegistry} [context.targets] Registry that resolves the source target; the default
     * registry when absent.
     * @returns {CjsAudioLibraryDocument} The validated audio-library document.
     * @throws {TypeError} When a source target is named and `targets` is not a `CjsToolTargetRegistry`.
     * @throws {Error} When the named target does not resolve or does not support audio.
     */
    static build(options = {}, { targets = TargetRegistry } = {})
    {
        return CjsAudioLibraryBuilder.build(
            ResolveTargetOptions(options, targets),
        );
    }

    /**
     * Builds one target-validated complete event/media library. A source
     * target, game or provider in the options is resolved to an audio-capable
     * target first.
     *
     * @param {object} [options={}] Bank options, as `CjsAudioLibraryBuilder.buildFromBanks` takes them.
     * @param {object} [context={}] Target policy.
     * @param {CjsToolTargetRegistry} [context.targets] Registry that resolves the source target; the default
     * registry when absent.
     * @returns {Promise<CjsAudioLibraryDocument>} The validated audio-library document.
     * @throws {TypeError} When a source target is named and `targets` is not a `CjsToolTargetRegistry`.
     * @throws {Error} When the named target does not resolve or does not support audio.
     */
    static buildFromBanks(options = {}, { targets = TargetRegistry } = {})
    {
        return CjsAudioLibraryBuilder.buildFromBanks(
            ResolveTargetOptions(options, targets),
        );
    }

    /**
     * Builds one hydrated library through the runtime-owned resource path. A
     * source target, game or provider in the options is resolved to an
     * audio-capable target first.
     *
     * @param {object} [options={}] Resource options, as `CjsAudioLibraryBuilder.buildFromResources` takes them.
     * @param {object} [context={}] Target policy.
     * @param {CjsToolTargetRegistry} [context.targets] Registry that resolves the source target; the default
     * registry when absent.
     * @returns {Promise<CjsAudioLibrary>} The hydrated audio library.
     * @throws {TypeError} When a source target is named and `targets` is not a `CjsToolTargetRegistry`.
     * @throws {Error} When the named target does not resolve or does not support audio.
     */
    static buildFromResources(options = {}, { targets = TargetRegistry } = {})
    {
        return CjsAudioLibraryBuilder.buildFromResources(
            ResolveTargetOptions(options, targets),
        );
    }

}

function ResolveTargetOptions(options, targets)
{
    const {
        sourceTarget,
        sourceGame,
        sourceProvider,
    } = options;

    if ([ sourceTarget, sourceGame, sourceProvider ].every(value =>
        value === null || value === undefined))
    {
        return options;
    }
    if (!(targets instanceof CjsToolTargetRegistry))
    {
        throw new TypeError(
            "Audio library targets must be a CjsToolTargetRegistry",
        );
    }

    const target = targets.RequireLibrary(targets.Resolve({
        target: sourceTarget ?? undefined,
        game: sourceGame ?? undefined,
        provider: sourceProvider ?? undefined,
    }), "audio");

    return {
        ...options,
        sourceTarget: target.id,
        sourceGame: target.game,
        sourceProvider: target.provider,
    };
}
