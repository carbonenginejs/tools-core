import fs from "node:fs/promises";
import { CjsAudioLibrary } from "@carbonenginejs/runtime/audio/library";

import { CjsToolCache } from "../cache/CjsToolCache.js";
import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";
import * as utils from "../utils.js";
import { CjsToolAudioBuilder } from "./CjsToolAudioBuilder.js";
import { CjsToolAudioMediaBuilder } from "./CjsToolAudioMediaBuilder.js";
import { CjsToolAudioSource } from "./CjsToolAudioSource.js";
import { CjsToolMusicSource } from "./CjsToolMusicSource.js";

/** @typedef {import("../target/CjsToolTarget.js").CjsToolTarget} CjsToolTarget */
/** @typedef {import("../indexing/CjsToolIndex.js").CjsToolIndex} CjsToolIndex */
/** @typedef {import("../indexing/CjsToolIndexSource.js").CjsToolIndexSource} CjsToolIndexSource */
/** @typedef {import("../indexing/CjsToolIndexOverlaySource.js").CjsToolIndexOverlaySource} CjsToolIndexOverlaySource */
/** @typedef {import("../internal/CjsToolBuildCache.js").CjsToolBuildCache} CjsToolBuildCache */
/** @typedef {import("./CjsToolAudioSource.js").CjsAudioLibraryDocument} CjsAudioLibraryDocument */

/**
 * The music source of one exact audio target, as
 * `CjsToolAudioRepository.OpenMusicTarget` opens it.
 *
 * @typedef {object} CjsToolMusicTarget
 * @property {CjsToolMusicSource} music The music source.
 * @property {string} sourceTarget Resolved target identifier.
 * @property {string} sourceGame The target's game.
 * @property {string} sourceProvider The target's provider.
 * @property {string} sourceBuild Exact build.
 */

/**
 * Opens exact-build prepared audio libraries and their indexed byte sources.
 *
 * The prepared library is the schema-v2 `audio` document in the shared
 * exact-build custom cache, where `build:audio` also installs it (with its
 * gzip sibling) when `--out` is omitted. A missing library is built on first
 * request from the build's own index rows, SoundbanksInfo and banks, using
 * `defaultLanguage` (or `en-us`) for the event-media graphs, unless
 * `autoPrepare` is false; it then answers 404.
 *
 * `materializeMedia: true` (the service's `--audio-individual-media`) copies
 * each embedded WEM into the content-addressed cache through
 * `CjsToolAudioMediaBuilder`, re-running only when that builder's recorded
 * stamp no longer matches the library's banks.
 */
export class CjsToolAudioRepository
{

    #cache = null;

    #memory = null;

    #defaultLanguage = null;

    #indexes = null;

    #libraries = new Map();

    #music = null;

    #materializeMedia = false;

    #targets = null;

    /**
     * Creates an exact-build audio repository over shared cache and indexes.
     *
     * @param {object} [options={}] Repository services and settings.
     * @param {?CjsToolBuildCache} [options.memory=null] Service build cache, such as `CjsToolBuildCache`, that
     * holds the opened libraries; a plain Map when null.
     * @param {CjsToolCache} [options.cache=new CjsToolCache()] Shared cache holding the prepared libraries.
     * @param {CjsToolIndex} options.indexes Index authority with `OpenTarget` and `ResolveTargetBuild`, such as
     * `CjsToolIndex`.
     * @param {CjsToolTargetRegistry} [options.targets=new CjsToolTargetRegistry()] Registry that resolves targets.
     * @param {?string} [options.defaultLanguage=null] Default audio language, lower-cased; `en-us` drives
     * auto-preparation when null.
     * @param {boolean} [options.autoPrepare=true] Build a missing library on first request; false answers 404.
     * @param {boolean} [options.materializeMedia=false] Copy each embedded WEM into the content-addressed cache.
     * @param {?object} [options.musicLibrary=null] Neutral music library; given together with `musicDirectory`.
     * @param {?string} [options.musicDirectory=null] Directory holding the music files; given together with
     * `musicLibrary`.
     * @throws {TypeError} When `cache`, `indexes` or `targets` is invalid, or only one of `musicLibrary` and
     * `musicDirectory` is given.
     */
    constructor({
        memory = null,
        cache = new CjsToolCache(),
        indexes,
        targets = new CjsToolTargetRegistry(),
        defaultLanguage = null,
        autoPrepare = true,
        materializeMedia = false,
        musicLibrary = null,
        musicDirectory = null,
    } = {})
    {
        if (!(cache instanceof CjsToolCache))
        {
            throw new TypeError("CjsToolAudioRepository cache must be a CjsToolCache");
        }

        if (!indexes
            || typeof indexes.OpenTarget !== "function"
            || typeof indexes.ResolveTargetBuild !== "function")
        {
            throw new TypeError(
                "CjsToolAudioRepository indexes must open and resolve target builds",
            );
        }

        if (!(targets instanceof CjsToolTargetRegistry))
        {
            throw new TypeError(
                "CjsToolAudioRepository targets must be a CjsToolTargetRegistry",
            );
        }

        this.#libraries = memory ? memory.CreateMap("audio.libraries",
            key => key.split("\0").slice(0, 2)) : new Map();
        this.#memory = memory;
        this.#cache = cache;
        this.#indexes = indexes;
        this.#targets = targets;
        this.#defaultLanguage = defaultLanguage === null
            || defaultLanguage === undefined
            ? null
            : String(defaultLanguage).trim().toLowerCase();
        if ((musicLibrary === null) !== (musicDirectory === null))
        {
            throw new TypeError(
                "CjsToolAudioRepository musicLibrary and musicDirectory must be supplied together",
            );
        }
        this.#music = musicLibrary === null
            ? null
            : new CjsToolMusicSource({
                library: musicLibrary,
                directory: musicDirectory,
            });
        this.#materializeMedia = materializeMedia === true;
        // Auto-preparation is the default: generated artifacts are
        // forward-looking, so a missing library is built from the exact
        // build's own inputs on first request unless explicitly disabled.
        this.autoPrepare = autoPrepare !== false;
        Object.freeze(this);
    }

    /**
     * Opens one prepared library together with its immutable indexed source.
     * Each target and exact build is loaded once; a failed load is forgotten
     * so the next request retries.
     *
     * @param {string} target Target identifier; it must support the `audio` library.
     * @param {string|number} build Exact build, or an alias such as `latest`.
     * @returns {Promise<CjsToolAudioSource>} The audio source over the library and its indexed bytes.
     * @throws {Error} When the target does not resolve or support audio, or the library is not prepared; the
     * last error carries `statusCode` 404.
     */
    async OpenTarget(target, build)
    {
        const resolvedTarget = this.#targets.RequireLibrary(
            this.#targets.Resolve({ target }),
            "audio",
        );
        const sourceIdentity = await this.#ResolveBuild(resolvedTarget, build);
        const key = `${resolvedTarget.id}\0${sourceIdentity.build}`;

        if (this.#memory && build === "latest")
        {
            this.#memory.MarkCurrent(resolvedTarget.id, "resources", sourceIdentity.build);
        }
        if (!this.#libraries.has(key))
        {
            const loading = this.#Load(resolvedTarget, sourceIdentity).catch(error =>
            {
                this.#libraries.delete(key);
                throw error;
            });

            this.#libraries.set(key, loading);
        }

        return this.#libraries.get(key);
    }

    /**
     * Opens only the configured neutral music source and exact target identity.
     *
     * This deliberately avoids loading or auto-preparing the Wwise audio
     * library; playlist browsing must remain a lightweight service operation.
     *
     * @param {string} target Target identifier; it must support the `audio` library.
     * @param {string|number} build Exact build, or an alias such as `latest`.
     * @returns {Promise<Readonly<CjsToolMusicTarget>>} The music source and the exact target identity.
     * @throws {Error} When no music library is configured (with `statusCode` 404), or the target does not
     * resolve or support audio.
     */
    async OpenMusicTarget(target, build)
    {
        if (!this.#music)
        {
            const missing = new Error("Music library is not configured");

            missing.statusCode = 404;
            throw missing;
        }

        const resolvedTarget = this.#targets.RequireLibrary(
            this.#targets.Resolve({ target }),
            "audio",
        );
        const sourceIdentity = await this.#ResolveBuild(
            resolvedTarget,
            build,
        );

        return Object.freeze({
            music: this.#music,
            sourceTarget: resolvedTarget.id,
            sourceGame: resolvedTarget.game,
            sourceProvider: resolvedTarget.provider,
            sourceBuild: sourceIdentity.build,
        });
    }

    /**
     * Resolves one requested build reference to an exact indexed identity. An
     * exact build is used as it is; anything else goes to the index authority.
     *
     * @param {CjsToolTarget} target Resolved audio target.
     * @param {string|number} build Exact build, or an alias such as `latest`.
     * @returns {Promise<Readonly<{build: string, client: ?string}>>} The exact build and its client.
     */
    async #ResolveBuild(target, build)
    {
        try
        {
            return Object.freeze({
                build: utils.normalizeExactBuild(build),
                client: target.client,
            });
        }
        catch
        {
            const resolved = await this.#indexes.ResolveTargetBuild(target.id, build);

            return Object.freeze({
                build: utils.normalizeExactBuild(resolved.build),
                client: resolved.client ?? target.client,
            });
        }
    }

    /**
     * Loads and validates one prepared audio library and indexed source. A
     * missing library is auto-prepared when allowed, and an out-of-date one is
     * materialized again when media materialization is on.
     *
     * @param {CjsToolTarget} target Resolved audio target.
     * @param {{build: string, client: ?string}} sourceIdentity Exact build and its client.
     * @returns {Promise<CjsToolAudioSource>} The audio source over the library and its indexed bytes.
     * @throws {Error} When the library is not prepared (with `statusCode` 404), or its file cannot be read.
     */
    async #Load(target, sourceIdentity)
    {
        let data = null;
        const filePath = this.#cache.GetCustomPath({
            target: target.id,
            game: target.game,
            provider: target.provider,
            build: sourceIdentity.build,
            name: "audio",
            version: "v2",
        });

        try
        {
            data = JSON.parse(await fs.readFile(filePath, "utf8"));
        }
        catch (error)
        {
            if (error?.code !== "ENOENT")
            {
                throw error;
            }
        }

        if (data === null && this.autoPrepare)
        {
            data = await this.#AutoPrepareLibrary(target, sourceIdentity);
        }

        if (data === null)
        {
            const missing = new Error(
                `Audio library is not prepared for ${target.id} build `
                + sourceIdentity.build,
            );

            missing.statusCode = 404;
            throw missing;
        }

        let library = data
            && typeof data === "object"
            && !Array.isArray(data)
            && data.audio
            && typeof data.audio === "object"
            && !Array.isArray(data.audio)
            && data.audio.schema === "carbonenginejs.audioLibrary"
                ? data.audio
                : data;
        let source = await this.#indexes.OpenTarget(
            target.id,
            sourceIdentity.build,
            { client: sourceIdentity.client ?? undefined },
        );

        if (this.#materializeMedia
            && HasMaterializableMedia(library)
            && !CjsToolAudioMediaBuilder.isCurrent(library, source))
        {
            library = await this.#MaterializeLibrary(
                target,
                sourceIdentity,
                library,
                source,
            );
            source = await this.#indexes.OpenTarget(
                target.id,
                sourceIdentity.build,
                { client: sourceIdentity.client ?? undefined },
            );
        }

        return new CjsToolAudioSource({
            library,
            source,
            defaultLanguage: this.#defaultLanguage,
            music: this.#music,
        });
    }

    /**
     * Builds and installs the audio library for one exact build from that
     * build's own inputs (index rows, SoundbanksInfo, bank bytes), mirroring
     * the deliberate build:audio pipeline with authored SFX, event media and,
     * when the music banks are indexed, the dynamic-music graph. The first
     * request per build carries the acquisition and parse cost; the installed
     * artifact answers every later request.
     *
     * @param {CjsToolTarget} target Resolved audio target.
     * @param {{build: string, client: ?string}} sourceIdentity Exact build and its client.
     * @returns {Promise<CjsAudioLibraryDocument>} the installed library document
     */
    async #AutoPrepareLibrary(target, sourceIdentity)
    {
        const source = await this.#indexes.OpenTarget(
            target.id,
            sourceIdentity.build,
            { client: sourceIdentity.client ?? undefined },
        );
        const indexEntries = source.Match("res:/audio/**", { root: "res" })
            .filter(match => match.storageKind !== "generated-cache")
            .map(match => ({
                logicalPath: match.record.logicalPath,
                storagePath: match.record.storagePath,
                checksum: match.record.checksum ?? "",
                byteLength: match.record.uncompressedSize ?? 0,
            }));
        const eventMediaLanguage = this.#defaultLanguage ?? "en-us";
        const loadedBanks = new Map();
        let library = await CjsToolAudioBuilder.buildFromResources({
            source,
            indexEntries,
            enrichment: null,
            language: eventMediaLanguage,
            sourceTarget: target.id,
            sourceGame: target.game,
            sourceProvider: target.provider,
            sourceBuild: sourceIdentity.build,
            generatedAt: new Date().toISOString(),
            async loadBank(bank, { sourceID })
            {
                const bytes = ToUint8Array(
                    (await source.Fetch(bank.resPath)).bytes,
                );

                loadedBanks.set(sourceID, bytes);
                return bytes;
            },
        }, { targets: this.#targets });

        if (this.#materializeMedia)
        {
            library = (await new CjsToolAudioMediaBuilder({
                cache: this.#cache,
                indexes: this.#indexes,
            }).Build({
                target: target.id,
                game: target.game,
                provider: target.provider,
                build: sourceIdentity.build,
                library: library.GetData(),
                bankBytes: loadedBanks,
            })).library;
            library = new CjsAudioLibrary(library);
        }

        const values = library.GetData();

        await this.#cache.WriteCustomLibrary({
            target: target.id,
            game: target.game,
            provider: target.provider,
            build: sourceIdentity.build,
            name: "audio",
            version: "v2",
        }, values);

        return values;
    }

    /**
     * Materializes an already prepared library without rebuilding its graph; answers the materialized library's data.
     * Every bank is fetched from the source, and the result is written back to the cache.
     *
     * @param {CjsToolTarget} target Resolved audio target.
     * @param {{build: string, client: ?string}} sourceIdentity Exact build and its client.
     * @param {CjsAudioLibraryDocument} library Prepared audio-library document.
     * @param {CjsToolIndexSource|CjsToolIndexOverlaySource} source Indexed byte source the banks are fetched from.
     * @returns {Promise<CjsAudioLibraryDocument>} The materialized library document.
     */
    async #MaterializeLibrary(target, sourceIdentity, library, source)
    {
        const loadedBanks = new Map();

        for (const [ sourceID, bank ] of Object.entries(library.banks))
        {
            loadedBanks.set(
                sourceID,
                ToUint8Array((await source.Fetch(bank.resPath)).bytes),
            );
        }

        const materialized = await new CjsToolAudioMediaBuilder({
            cache: this.#cache,
            indexes: this.#indexes,
        }).Build({
            target: target.id,
            game: target.game,
            provider: target.provider,
            build: sourceIdentity.build,
            library,
            bankBytes: loadedBanks,
        });
        const libraryData = new CjsAudioLibrary(materialized.library).GetData();

        await this.#cache.WriteCustomLibrary({
            target: target.id,
            game: target.game,
            provider: target.provider,
            build: sourceIdentity.build,
            name: "audio",
            version: "v2",
        }, libraryData);

        return libraryData;
    }

}

function ToUint8Array(value)
{
    if (value instanceof Uint8Array)
    {
        return value;
    }

    return new Uint8Array(value);
}

function HasMaterializableMedia(library)
{
    return Object.values(library?.embeddedMedia ?? {}).some(value =>
        (Array.isArray(value) ? value : [ value ]).some(record =>
            [ "wem", "audio/x-wem", "application/x-wem" ].includes(
                String(record?.mediaType ?? "").trim().toLowerCase(),
            )));
}
