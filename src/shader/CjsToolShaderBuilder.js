import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { resFileAddress } from "@carbonenginejs/runtime/utils/resfile";

import { CjsToolIndexOverlayStore } from "../indexing/CjsToolIndexOverlayStore.js";
import { CjsToolShaderTargetRegistry } from "./CjsToolShaderTargetRegistry.js";
import { CjsToolTargetRegistry } from "../target/CjsToolTargetRegistry.js";
import * as utils from "../utils.js";

/** @typedef {import("./CjsToolShaderTarget.js").CjsToolShaderTarget} CjsToolShaderTarget */
/** @typedef {import("../target/CjsToolTarget.js").CjsToolTarget} CjsToolTarget */
/** @typedef {import("../indexing/CjsToolIndex.js").CjsToolIndex} CjsToolIndex */
/** @typedef {import("../indexing/CjsToolIndexSource.js").CjsToolIndexSource} CjsToolIndexSource */
/** @typedef {import("../indexing/CjsToolIndexOverlaySource.js").CjsToolIndexOverlaySource} CjsToolIndexOverlaySource */

/**
 * What `Build` reads from its options: selection, output and publication policy. Every member is optional.
 *
 * @typedef {object} CjsToolShaderBuildOptions
 * @property {string} [shaderTarget] Shader target identifier, looked up in the shader target registry.
 * @property {string|number} [build="latest"] Exact build, or `latest`; an injected source answers `latest`
 *   with its own build.
 * @property {CjsToolIndexSource|CjsToolIndexOverlaySource|null} [source=null] Indexed source to build from;
 *   opened through the index when null.
 * @property {?function(object): (void|Promise<void>)} [onProgress=null] Receives each progress event, frozen,
 *   named by its `event` field.
 * @property {string} [qualificationLevel] `package`, `structural` or `native-hlslcc`; the target's own
 *   level when absent, and never weaker than it.
 * @property {boolean} [dryRun=false] Stop after the catalog and answer it with a `catalog` report.
 * @property {boolean} [catalogOnly=false] The same as `dryRun`.
 * @property {Array<object>} [resolutions] Index resolutions to build, used as given.
 * @property {Array<string>} [sourcePaths] Source paths to resolve; every path the target supports when
 *   absent and `resolutions` is not given.
 * @property {Array<string>} [qualityTiers] Quality tiers to keep, such as `hi` or `sm_hi`; all when absent.
 * @property {string} [outputDirectory] Root the output directory is published under; `artifacts/shaders`
 *   under the working directory when absent.
 * @property {CjsToolIndexOverlayStore|null} [overlays] Overlay store, in place of the one the builder was
 *   given.
 * @property {boolean} [rebuild=false] Translate every shader again rather than reuse stored translations.
 * @property {number} [concurrency=4] Shaders translated at once, an integer from 1 to 64.
 * @property {string|number|Date|null} [generatedAt=null] Generation time written into the report.
 * @property {boolean} [diagnostic=false] Allow failures, and publish a build that did not qualify instead of
 *   throwing; such a build is not installed.
 * @property {boolean} [overwrite=false] Replace an existing output directory that is not reused.
 * @property {boolean} [force=false] The same as `overwrite`.
 * @property {boolean} [reuseExisting=true] Keep an existing output directory whose report hash matches.
 * @property {object} [conversionPolicy] Conversion settings laid over the target's selection policy.
 * @property {function(Buffer, object): (object|Promise<object>)} [qualifyEffect] Native qualifier, in place of
 *   the format adapter's `qualifyEffect`; called with the adapter as `this`.
 * @property {boolean} [installOverlay=true] False publishes the output without installing an overlay.
 * @property {boolean} [replaceOverlay=false] Replace the installed overlay rather than revise it.
 */

const BuilderVersion = "0.1.0";

/**
 * Shared Node orchestration for independently importable shader builders.
 *
 * A build catalogs the exact build's `effect.dx11` sources for the target's
 * quality tiers, requires each indexed source to declare its size and MD5,
 * hands whole-effect conversion to the backend's format package, and stages a
 * deterministic report plus a content-addressed overlay (with a droppable copy
 * under `<output>/overlay/`). Output profiles are `effect.webgl2` and
 * `effect.webgpu`; the Carbon WebGL/WebGPU containers are package formats, not
 * resource profiles.
 */
export class CjsToolShaderBuilder
{

    /**
     * This class's name, for the artifacts it writes.
     *
     * DECLARED, not read off the constructor. `this.constructor.name` was
     * what wrote the builder into every build report and every overlay's
     * provenance, and a class name is not a durable identity: a minifier
     * renames it, so a bundled build would have stamped `t` or `Bn` into
     * files that outlive the process and are compared by hash. Nothing
     * would have failed - the reports would simply have recorded a builder
     * nobody can identify.
     *
     * This is the same problem the runtime's class define solves for models, by the same
     * means: a name stamped on the constructor rather than inferred from it,
     * so the identity survives a boundary that does not preserve function
     * names. A model registered there gets it for free and serializes as
     * `_type`; a plain class like this one declares it here, and writes the
     * same field.
     *
     * A subclass must declare its own.
     */
    static className = "CjsToolShaderBuilder";

    #backend = "";


    #format = null;

    #formatPackage = "";

    #formatExport = "";

    #index = null;

    #overlays = null;

    #shaderTargets = null;

    #targets = null;

    /**
     * Configures one backend builder with its format adapter, target registries,
     * indexes, and overlay store.
     *
     * @param {object} options Builder configuration.
     * @param {string} options.backend Backend name, `webgl` or `webgpu`.
     * @param {string} options.formatPackage Package the format adapter is imported from.
     * @param {string} options.formatExport Named export of that package holding the adapter.
     * @param {?object} [options.format=null] Format adapter with `buildEffect` and `inspect`; imported on first use
     * when null.
     * @param {?CjsToolIndex} [options.index=null] Index source with `ResolveTargetBuild` and `OpenTarget`, such as
     * `CjsToolIndex`; needed unless every build injects its source.
     * @param {?CjsToolIndexOverlayStore} [options.overlays=null] Overlay store the output is installed into.
     * @param {CjsToolShaderTargetRegistry} [options.shaderTargets=new CjsToolShaderTargetRegistry()] Shader target
     * registry.
     * @param {CjsToolTargetRegistry} [options.targets=new CjsToolTargetRegistry()] Public target registry.
     * @throws {TypeError} When a registry or the overlay store has the wrong type.
     */
    constructor({
        backend,
        formatPackage,
        formatExport,
        format = null,
        index = null,
        overlays = null,
        shaderTargets = new CjsToolShaderTargetRegistry(),
        targets = new CjsToolTargetRegistry(),
    })
    {
        if (!(shaderTargets instanceof CjsToolShaderTargetRegistry))
        {
            throw new TypeError("Shader builder targets must be a CjsToolShaderTargetRegistry");
        }

        if (!(targets instanceof CjsToolTargetRegistry))
        {
            throw new TypeError("Shader builder tool targets must be a CjsToolTargetRegistry");
        }

        if (overlays !== null && !(overlays instanceof CjsToolIndexOverlayStore))
        {
            throw new TypeError("Shader builder overlays must be a CjsToolIndexOverlayStore or null");
        }

        this.#backend = String(backend);
        this.#formatPackage = String(formatPackage);
        this.#formatExport = String(formatExport);
        this.#format = format;
        this.#index = index;
        this.#overlays = overlays;
        this.#shaderTargets = shaderTargets;
        this.#targets = targets;
    }

    /**
     * Builds an exact source corpus, stages it, and optionally installs it.
     *
     * @param {CjsToolShaderBuildOptions} [options={}] Build, selection, output, and publication policy.
     * @returns {Promise<object>} Immutable build result and deterministic report.
     * @throws {TypeError} When `onProgress` is neither a function nor null, `concurrency` is not an integer from
     *   1 to 64, `qualityTiers` is not a non-empty array, the build is not exact, no index source is
     *   configured, or the format adapter lacks `buildEffect` or `inspect`.
     * @throws {Error} When the shader target is not registered (`statusCode` 404), the qualification level is
     *   unknown or weaker than the target's, the target's output profile is not this builder's, the source's
     *   identity or the catalog's build does not match, no source resource is selected, the build did not
     *   qualify and `diagnostic` is not true (the error carries `report`), or the output directory exists and
     *   is neither reused nor overwritten.
     */
    async Build(options = {})
    {
        const startedAt = Date.now();
        const progress = normalizeProgress(options.onProgress);
        const shaderTarget = this.#shaderTargets.Get(options.shaderTarget);
        // The folder the artifact lands in is what identifies its type, so the
        // builder checks that rather than a parallel discriminator.
        const expectedProfile = this.#backend === "webgl" ? "effect.webgl2" : "effect.webgpu";
        const qualificationLevel = normalizeQualificationLevel(
            options.qualificationLevel,
            shaderTarget.qualificationPolicy.level,
        );

        await progress({
            event: "build-start",
            backend: this.#backend,
            shaderTarget: shaderTarget.id,
            requestedBuild: String(options.build ?? "latest"),
        });

        if (shaderTarget.outputProfile !== expectedProfile)
        {
            throw new Error(
                `${this.constructor.builderId} cannot build ${shaderTarget.outputProfile} `
                + `target ${shaderTarget.id}`,
            );
        }

        const toolTarget = this.#targets.RequireLibrary(shaderTarget.target, "shader");
        const { source, exactBuild } = await this.#OpenSource(
            shaderTarget,
            options.build ?? "latest",
            options.source ?? null,
        );

        await progress({
            event: "source-opened",
            shaderTarget: shaderTarget.id,
            build: exactBuild,
            elapsedMs: Date.now() - startedAt,
        });

        const resolutions = this.#ResolveSources(source, shaderTarget, options);
        const catalog = shaderTarget.CreateCatalogFromResolutions(resolutions, {
            targets: this.#targets,
        });

        if (catalog.build !== exactBuild)
        {
            throw new Error(`Shader catalog build mismatch: ${catalog.build} and ${exactBuild}`);
        }

        await progress({
            event: "catalog-ready",
            shaderTarget: shaderTarget.id,
            build: exactBuild,
            sourceCount: catalog.entries.length,
            elapsedMs: Date.now() - startedAt,
        });

        if (options.dryRun === true || options.catalogOnly === true)
        {
            const result = utils.freezeData({
                status: "catalog",
                catalog,
                report: this.#CreateCatalogReport(
                    shaderTarget,
                    catalog,
                    qualificationLevel,
                ),
                directory: null,
                overlay: null,
            });

            await progress({
                event: "build-complete",
                status: result.status,
                shaderTarget: shaderTarget.id,
                build: exactBuild,
                elapsedMs: Date.now() - startedAt,
            });

            return result;
        }

        const format = await this.#LoadFormat();
        const outputRoot = path.resolve(options.outputDirectory
            ?? path.join(process.cwd(), "artifacts", "shaders"));
        const stageDirectory = path.join(
            outputRoot,
            `.${shaderTarget.id}-${exactBuild}.stage-${crypto.randomUUID()}`,
        );
        const entries = new Array(catalog.entries.length);
        const staged = [];

        // One scalar decides whether ANY stored translation may be reused, so it
        // is read once rather than per shader. It names this orchestration and
        // the qualification level - the latter because a payload built to a
        // weaker level must not satisfy a build asking for a stronger one, which
        // is the one case the caller cannot reasonably be expected to catch.
        //
        // It deliberately does NOT name a version of our emitted output.
        //
        // There is nowhere honest to read one from. `format.packageVersion` is
        // CCP's container version: it does not move when our emitter changes and
        // does move when their container does, so it is wrong in both
        // directions. A version of our own could go in the per-backend block,
        // which is our addition to the container rather than CCP's - but reading
        // it back would mean fetching and parsing every stored payload to decide
        // whether to rebuild it, which is most of the work being avoided. And
        // inventing one here only moves the problem to remembering to bump it.
        //
        // So the emitter changing is the CALLER's to declare, with --rebuild.
        // That is a smaller thing to get right than a version that silently
        // means "reuse is safe" when nobody updated it.
        const overlays = options.overlays ?? this.#overlays;
        const suffix = translatedPayloadSuffix(shaderTarget);
        const marker = { builder: BuilderVersion, qualification: qualificationLevel };
        const storedMarkers = overlays ? await overlays.ReadTranslationMarkers() : {};
        const reuseTranslations = options.rebuild !== true
            && Boolean(overlays)
            && sameTranslationMarker(storedMarkers[suffix], marker);

        await fs.mkdir(stageDirectory, { recursive: true });

        await progress({
            event: "staging-start",
            shaderTarget: shaderTarget.id,
            build: exactBuild,
            sourceCount: catalog.entries.length,
            concurrency: normalizeConcurrency(options.concurrency ?? 4),
            directory: stageDirectory,
            elapsedMs: Date.now() - startedAt,
        });

        try
        {
            await runConcurrent(catalog.entries, options.concurrency ?? 4, async (entry, index) =>
            {
                const entryStartedAt = Date.now();
                const resolution = resolutions.find((item) =>
                    item.logicalPath === entry.sourcePath);

                await progress({
                    event: "entry-start",
                    index,
                    total: catalog.entries.length,
                    sourcePath: entry.sourcePath,
                    outputPath: entry.outputPath,
                    elapsedMs: Date.now() - startedAt,
                });

                entries[index] = await this.#BuildEntry({
                    source,
                    resolution,
                    entry,
                    shaderTarget,
                    toolTarget,
                    exactBuild,
                    format,
                    options: { ...options, reuseTranslations, overlays },
                    qualificationLevel,
                    stageDirectory,
                    staged,
                });

                await progress({
                    event: "entry-complete",
                    index,
                    total: catalog.entries.length,
                    sourcePath: entry.sourcePath,
                    outputPath: entry.outputPath,
                    status: entries[index].status,
                    error: entries[index].error,
                    durationMs: Date.now() - entryStartedAt,
                    elapsedMs: Date.now() - startedAt,
                });
            });

            const report = this.#CreateReport({
                shaderTarget,
                toolTarget,
                exactBuild,
                entries,
                generatedAt: options.generatedAt ?? null,
                format,
                qualificationLevel,
            });
            const reportText = `${JSON.stringify(report, null, 2)}\n`;
            const reportSha256 = hash("sha256", reportText);
            const overlayName = `${shaderTarget.overlay}-${exactBuild}-b${BuilderVersion}-${reportSha256.slice(0, 12)}`;
            const reportWithIdentity = utils.freezeData({
                ...report,
                reportSha256,
                overlay: overlayName,
            });
            const qualified = reportWithIdentity.counts.failed === 0
                && reportWithIdentity.counts.unsupported === 0
                && reportWithIdentity.counts.unqualified === 0;

            await progress({
                event: "report-ready",
                shaderTarget: shaderTarget.id,
                build: exactBuild,
                counts: reportWithIdentity.counts,
                qualified,
                reportSha256,
                elapsedMs: Date.now() - startedAt,
            });

            await fs.writeFile(
                path.join(stageDirectory, "build-report.json"),
                `${JSON.stringify(reportWithIdentity, null, 2)}\n`,
                "utf8",
            );

            if (!qualified && options.diagnostic !== true)
            {
                const error = new Error(
                    `Shader build ${shaderTarget.id}/${exactBuild} did not qualify: `
                    + `${reportWithIdentity.counts.failed} failed, `
                    + `${reportWithIdentity.counts.unsupported} unsupported, `
                    + `${reportWithIdentity.counts.unqualified} unqualified`,
                );

                error.report = reportWithIdentity;
                throw error;
            }

            const finalDirectory = path.join(outputRoot, overlayName);
            const directory = await publishDirectory(stageDirectory, finalDirectory, {
                overwrite: options.overwrite === true || options.force === true,
                reuse: options.reuseExisting !== false,
                reportSha256,
            });

            await progress({
                event: "publication-complete",
                directory,
                elapsedMs: Date.now() - startedAt,
            });

            const overlay = qualified
                ? await this.#InstallOverlay({
                    shaderTarget,
                    toolTarget,
                    exactBuild,
                    overlayName,
                    report: reportWithIdentity,
                    sourceDirectory: directory,
                    staged,
                    options,
                })
                : null;

            if (overlay)
            {
                // Record what produced these payloads only once they are stored.
                // Written after the install, so an interrupted build leaves the
                // marker naming the PREVIOUS converter: the next run then
                // rebuilds rather than reusing a half-written set. Claiming a
                // version before the payloads exist would invert that.
                await overlays.WriteTranslationMarker(suffix, marker);

                // The build output carries a droppable copy of the overlay: the
                // two files that ARE the overlay, since the payloads live in the
                // shared store. Copying this directory into an overlays folder
                // installs it, with nothing machine-specific inside.
                const published = await CopyOverlayFiles(overlay, path.join(directory, "overlay"));

                await progress({
                    event: "overlay-complete",
                    name: overlay.name,
                    directory: overlay.directory,
                    artifact: published,
                    reused: overlay.reused === true,
                    replaced: overlay.replaced === true,
                    elapsedMs: Date.now() - startedAt,
                });
            }

            const result = utils.freezeData({
                status: qualified ? "qualified" : "diagnostic",
                catalog,
                report: reportWithIdentity,
                directory,
                overlay,
            });

            await progress({
                event: "build-complete",
                status: result.status,
                shaderTarget: shaderTarget.id,
                build: exactBuild,
                counts: reportWithIdentity.counts,
                directory,
                elapsedMs: Date.now() - startedAt,
            });

            return result;
        }
        catch (error)
        {
            await progress({
                event: "build-error",
                shaderTarget: shaderTarget.id,
                build: exactBuild,
                error: serializeProgressError(error),
                elapsedMs: Date.now() - startedAt,
            });
            await fs.rm(stageDirectory, { recursive: true, force: true });
            throw error;
        }
    }

    /**
     * Opens an injected or indexed shader source at a validated exact build.
     * An injected source answers `latest` with its own build.
     *
     * @param {CjsToolShaderTarget} shaderTarget Shader target being built.
     * @param {string|number} build Exact build, or `latest`.
     * @param {?(CjsToolIndexSource|CjsToolIndexOverlaySource)} injectedSource Caller-supplied indexed source, or
     * null to open one through the index.
     * @returns {Promise<{source: (CjsToolIndexSource|CjsToolIndexOverlaySource), exactBuild: string}>} The source
     * and its exact build.
     * @throws {TypeError} When the build is not exact, or no index source is configured.
     * @throws {Error} When the source's identity does not match the shader target.
     */
    async #OpenSource(shaderTarget, build, injectedSource)
    {
        if (injectedSource)
        {
            const exactBuild = utils.normalizeExactBuild(build === "latest"
                ? injectedSource.build
                : build, {
                message: `Injected shader sources require an exact build: ${build}`,
            });

            validateSourceIdentity(injectedSource, shaderTarget, exactBuild, this.#targets);
            return { source: injectedSource, exactBuild };
        }

        if (!this.#index
            || typeof this.#index.ResolveTargetBuild !== "function"
            || typeof this.#index.OpenTarget !== "function")
        {
            throw new TypeError("Shader builder requires a CjsToolIndex-compatible index source");
        }

        const resolution = await this.#index.ResolveTargetBuild(shaderTarget.target, build);
        const exactBuild = utils.normalizeExactBuild(resolution.build);
        const source = await this.#index.OpenTarget(shaderTarget.target, exactBuild);

        validateSourceIdentity(source, shaderTarget, exactBuild, this.#targets);
        return { source, exactBuild };
    }

    /**
     * Selects and deterministically orders the shader resource resolutions
     * included in a build.
     *
     * @param {CjsToolIndexSource|CjsToolIndexOverlaySource} source Indexed source with `Match` and `Resolve`.
     * @param {CjsToolShaderTarget} shaderTarget Shader target being built.
     * @param {object} options Build options.
     * @param {object[]} [options.resolutions] Resolutions to use as given.
     * @param {string[]} [options.sourcePaths] Source paths to resolve; every supported path when absent.
     * @param {string[]} [options.qualityTiers] Quality tiers to keep; all when absent.
     * @returns {object[]} The selected resolutions, sorted by logical path.
     * @throws {Error} When nothing is selected.
     */
    #ResolveSources(source, shaderTarget, options)
    {
        let resolutions;

        if (Array.isArray(options.resolutions))
        {
            resolutions = [ ...options.resolutions ];
        }
        else
        {
            const paths = Array.isArray(options.sourcePaths)
                ? options.sourcePaths
                : source.Match("*")
                    .map((resolution) => resolution.logicalPath)
                    .filter((logicalPath) => shaderTarget.SupportsSourcePath(logicalPath));

            resolutions = paths.map((logicalPath) => source.Resolve(logicalPath));
        }

        const requestedTiers = normalizeRequestedTiers(options.qualityTiers);

        if (requestedTiers)
        {
            resolutions = resolutions.filter((resolution) => requestedTiers.some((tier) =>
                resolution.logicalPath.endsWith(`.sm_${tier}`)));
        }

        if (!resolutions.length)
        {
            throw new Error(`Shader target ${shaderTarget.id} has no selected source resources`);
        }

        return resolutions.sort((left, right) =>
            left.logicalPath.localeCompare(right.logicalPath));
    }

    /**
     * Reads, translates, validates, and stages one resolved shader artifact with
     * its report entry. A failure is reported in the entry, not thrown.
     *
     * @param {object} context Entry inputs.
     * @param {CjsToolIndexSource|CjsToolIndexOverlaySource} context.source Indexed source the effect is fetched from.
     * @param {object} context.resolution Index resolution of the source effect.
     * @param {{sourcePath: string, outputPath: string}} context.entry Catalog entry.
     * @param {CjsToolShaderTarget} context.shaderTarget Shader target being built.
     * @param {CjsToolTarget} context.toolTarget Public target the sources come from.
     * @param {string} context.exactBuild Exact build.
     * @param {object} context.format Format adapter.
     * @param {object} context.options Build options, with `reuseTranslations` and `overlays` resolved.
     * @param {string} context.qualificationLevel Qualification level required.
     * @param {string} context.stageDirectory Directory the output is staged in.
     * @param {object[]} context.staged Staged overlay rows; the output's row is appended.
     * @returns {Promise<Readonly<object>>} The report entry, with its `qualified`, `generated`, `unsupported` or
     * `failed` status.
     */
    async #BuildEntry({
        source,
        resolution,
        entry,
        shaderTarget,
        toolTarget,
        exactBuild,
        format,
        options,
        qualificationLevel,
        stageDirectory,
        staged,
    })
    {
        const base = {
            sourcePath: entry.sourcePath,
            outputPath: entry.outputPath,
            sourceFamily: shaderTarget.selectionPolicy.sourceFamily,
            shaderModel: shaderTarget.selectionPolicy.sourceFamily.includes("sm5.1")
                ? "5.1"
                : "5.0",
        };

        try
        {
            requireContentIdentity(resolution);

            // Nothing below this needs doing if the answer is already stored.
            //
            // A translation is a pure function of its input bytes and its
            // converter. The output's address IS the input's address plus the
            // backend, and the input's md5 is in the index row - so whether this
            // exact translation already exists is answerable from the row alone,
            // before fetching the source, let alone translating it. The
            // converter half is one scalar per backend, checked once per build.
            //
            // Reusing carries the qualification forward, which is sound because
            // the marker includes the qualification level: a build asking for a
            // stricter level than the stored payloads were made under does not
            // match, and everything is built again.
            const reused = await this.#ReuseStoredTranslation({
                resolution,
                entry,
                shaderTarget,
                exactBuild,
                options,
                qualificationLevel,
                stageDirectory,
                staged,
                base,
            });

            if (reused)
            {
                return reused;
            }

            const payload = await source.Fetch(resolution.logicalPath, {
                indexName: resolution.indexName,
            });
            // Fetch validated these when it downloaded them.
            const sourceBytes = Buffer.from(payload.bytes);
            const sourceMd5 = hash("md5", sourceBytes);
            const sourceSha256 = hash("sha256", sourceBytes);
            const sourceIdentity = {
                filePath: resolution.logicalPath,
                logicalPath: resolution.logicalPath,
                game: toolTarget.game,
                client: toolTarget.client,
                build: exactBuild,
                byteLength: sourceBytes.byteLength,
                md5: sourceMd5,
                sha256: sourceSha256,
            };
            const conversionPolicy = {
                ...shaderTarget.selectionPolicy,
                ...(options.conversionPolicy ?? {}),
            };
            const result = await format.buildEffect(sourceBytes, {
                source: resolution.logicalPath,
                outputPath: entry.outputPath,
                sourceIdentity,
                allPermutations: conversionPolicy.permutationMode === "all",
                allowFailures: options.diagnostic === true,
                permutation: conversionPolicy.permutation ?? undefined,
                selection: conversionPolicy.selection ?? undefined,
                technique: conversionPolicy.technique ?? undefined,
                pass: conversionPolicy.pass ?? undefined,
                stage: conversionPolicy.stage ?? undefined,
                emitterOptions: conversionPolicy.emitterOptions ?? undefined,
                qualificationLevel,
                generatedAt: options.generatedAt ?? null,
            });
            validatePackageProvenance(result, {
                sourcePath: resolution.logicalPath,
                outputPath: entry.outputPath,
                sourceIdentity,
            });
            let qualification = result.qualification ?? { ok: true, level: "package" };

            if (!qualificationMeets(qualification, qualificationLevel)
                && qualificationLevel === "native-hlslcc")
            {
                const qualifyEffect = options.qualifyEffect ?? format.qualifyEffect;

                if (typeof qualifyEffect !== "function")
                {
                    throw new Error(
                        `${this.#formatPackage} does not expose a format-owned `
                        + "native HLSLcc qualifier",
                    );
                }

                const nativeResult = await qualifyEffect.call(format, sourceBytes, {
                    source: resolution.logicalPath,
                    outputPath: entry.outputPath,
                    sourceIdentity,
                    packageResult: result,
                });

                qualification = nativeResult?.qualification ?? nativeResult;
            }

            const outputBytes = Buffer.from(result.bytes);
            const inspection = format.inspect(outputBytes, { source: entry.outputPath });
            const qualified = qualificationMeets(qualification, qualificationLevel);
            const relativePath = `res/${entry.outputPath.slice("res:/".length)}`;
            const outputFile = safeJoin(stageDirectory, relativePath);

            await fs.mkdir(path.dirname(outputFile), { recursive: true });
            await fs.writeFile(outputFile, outputBytes);
            staged.push({
                logicalPath: entry.outputPath,
                location: relativePath.replaceAll("\\", "/"),

                // A translation is derived from exactly ONE indexed payload, so
                // it is stored beside that payload under the same identity with
                // the backend appended - not hashed itself. Hashing the output
                // would mint a second identity for something that already has
                // one, and would then need a map from source to output to be
                // useful. This way the lookup is the same lookup with a suffix.
                //
                // The suffix follows the output tree, so if the tree is ever
                // renamed the payload name is renamed with it and cannot drift.
                address: `${resFileAddress(resolution.logicalPath, sourceMd5)}`
                    + `.${translatedPayloadSuffix(shaderTarget)}`,
                checksum: hash("md5", outputBytes),
                uncompressedSize: outputBytes.byteLength,
                compressedSize: outputBytes.byteLength,
            });

            return utils.freezeData({
                ...base,
                status: qualified ? "qualified" : "generated",
                sourceSize: sourceBytes.byteLength,
                sourceMd5,
                outputSize: outputBytes.byteLength,
                outputMd5: hash("md5", outputBytes),
                stageProvenance: result.info ?? null,
                permutationProvenance: result.metadata?.selectedOptions
                    ?? result.metadata?.variants
                    ?? null,
                packageInspection: inspection,
                qualification,
                error: null,
            });
        }
        catch (error)
        {
            const unsupported = /not supported|unsupported|unimplementable/iu.test(error.message);

            return utils.freezeData({
                ...base,
                status: unsupported ? "unsupported" : "failed",
                sourceSize: resolution.record?.uncompressedSize ?? null,
                sourceMd5: resolution.record?.checksum ?? null,
                outputSize: null,
                outputMd5: null,
                stageProvenance: null,
                permutationProvenance: null,
                packageInspection: null,
                qualification: null,
                error: {
                    name: error.name,
                    message: error.message,
                },
            });
        }
    }

    /**
     * Creates the versioned report for a catalog-only shader target inspection.
     *
     * @param {CjsToolShaderTarget} shaderTarget Shader target inspected.
     * @param {object} catalog Catalog from `CreateCatalogFromResolutions`.
     * @param {string} qualificationLevel Qualification level that a build would require.
     * @returns {object} The `carbon.shader-build-report` with `catalog` status.
     */
    #CreateCatalogReport(shaderTarget, catalog, qualificationLevel)
    {
        return {
            schema: "carbon.shader-build-report",
            version: 1,
            status: "catalog",
            builder: { _type: this.constructor.className, version: BuilderVersion },
            backend: this.#backend,
            shaderTarget: shaderTarget.id,
            target: catalog.target,
            game: catalog.game,
            provider: catalog.provider,
            client: catalog.client,
            build: catalog.build,
            sourceProfile: shaderTarget.sourceProfile,
            outputProfile: shaderTarget.outputProfile,
            sourceFamilies: shaderTarget.sourceFamilies,
            selectionPolicy: shaderTarget.selectionPolicy,
            qualificationPolicy: shaderTarget.qualificationPolicy,
            qualificationLevel,
            entries: catalog.entries,
        };
    }

    /**
     * Summarizes a completed backend build with exact identity, qualification,
     * and per-entry outcomes.
     *
     * @param {object} context Report inputs.
     * @param {CjsToolShaderTarget} context.shaderTarget Shader target built.
     * @param {CjsToolTarget} context.toolTarget Public target the sources came from.
     * @param {string} context.exactBuild Exact build.
     * @param {object[]} context.entries Report entries, in catalog order.
     * @param {?(string|number|Date)} context.generatedAt Generation time, or null.
     * @param {object} context.format Format adapter.
     * @param {string} context.qualificationLevel Qualification level required.
     * @returns {object} The `carbon.shader-build-report`, `complete` only when every entry qualified.
     */
    #CreateReport({
        shaderTarget,
        toolTarget,
        exactBuild,
        entries,
        generatedAt,
        format,
        qualificationLevel,
    })
    {
        const counts = {
            generated: entries.filter((entry) =>
                [ "generated", "qualified" ].includes(entry.status)).length,
            qualified: entries.filter((entry) => entry.status === "qualified").length,
            unsupported: entries.filter((entry) => entry.status === "unsupported").length,
            failed: entries.filter((entry) => entry.status === "failed").length,
        };

        counts.unqualified = counts.generated - counts.qualified;

        return {
            schema: "carbon.shader-build-report",
            version: 1,
            status: counts.failed || counts.unsupported || counts.unqualified
                ? "incomplete"
                : "complete",
            generatedAt: generatedAt === null ? null : new Date(generatedAt).toISOString(),
            builder: { _type: this.constructor.className, version: BuilderVersion },
            backend: this.#backend,
            formatPackage: this.#formatPackage,
            formatPackageVersion: format.packageVersion ?? null,
            shaderTarget: shaderTarget.id,
            target: toolTarget.id,
            game: toolTarget.game,
            provider: toolTarget.provider,
            client: toolTarget.client,
            build: exactBuild,
            sourceProfile: shaderTarget.sourceProfile,
            outputProfile: shaderTarget.outputProfile,
            sourceFamilies: shaderTarget.sourceFamilies,
            selectionPolicy: shaderTarget.selectionPolicy,
            qualificationPolicy: shaderTarget.qualificationPolicy,
            qualificationLevel,
            counts,
            entries,
        };
    }

    /**
     * Returns a completed entry when this translation is already stored, or
     * null when it has to be built. A reused payload is staged like a new one.
     *
     * @param {object} context Reuse inputs.
     * @param {object} context.resolution Index resolution of the source effect.
     * @param {{sourcePath: string, outputPath: string}} context.entry Catalog entry.
     * @param {CjsToolShaderTarget} context.shaderTarget Shader target being built.
     * @param {string} context.exactBuild Exact build.
     * @param {object} context.options Build options; reuse needs `reuseTranslations` true and an overlay store.
     * @param {string} context.qualificationLevel Qualification level required.
     * @param {string} context.stageDirectory Directory the output is staged in.
     * @param {object[]} context.staged Staged overlay rows; the output's row is appended.
     * @param {object} context.base Report fields shared by every outcome.
     * @returns {Promise<?Readonly<object>>} The `qualified` report entry, or null when nothing is stored.
     */
    async #ReuseStoredTranslation({
        resolution,
        entry,
        shaderTarget,
        exactBuild,
        options,
        qualificationLevel,
        stageDirectory,
        staged,
        base,
    })
    {
        const overlays = options.overlays ?? this.#overlays;

        if (!overlays || options.reuseTranslations !== true)
        {
            return null;
        }

        const address = `${resFileAddress(resolution.logicalPath, resolution.record.checksum)}`
            + `.${translatedPayloadSuffix(shaderTarget)}`;

        if (!await overlays.HasStoredPayload(address))
        {
            return null;
        }

        const outputBytes = await overlays.ReadStoredPayload(address);
        const relativePath = `res/${entry.outputPath.slice("res:/".length)}`;
        const outputFile = safeJoin(stageDirectory, relativePath);

        await fs.mkdir(path.dirname(outputFile), { recursive: true });
        await fs.writeFile(outputFile, outputBytes);
        staged.push({
            logicalPath: entry.outputPath,
            location: relativePath.replaceAll("\\", "/"),
            address,
            checksum: hash("md5", outputBytes),
            uncompressedSize: outputBytes.byteLength,
            compressedSize: outputBytes.byteLength,
        });

        return utils.freezeData({
            ...base,
            status: "qualified",
            reused: true,
            build: exactBuild,
            sourceSize: resolution.record.uncompressedSize,
            sourceMd5: resolution.record.checksum,
            outputSize: outputBytes.byteLength,
            outputMd5: hash("md5", outputBytes),
            stageProvenance: null,
            permutationProvenance: null,
            packageInspection: null,
            qualification: { ok: true, level: qualificationLevel, reused: true },
            error: null,
        });
    }

    /**
     * Publishes staged shader artifacts and their index as an exact-build
     * generated overlay.
     *
     * @param {object} context Installation inputs.
     * @param {CjsToolShaderTarget} context.shaderTarget Shader target built.
     * @param {CjsToolTarget} context.toolTarget Public target the sources came from.
     * @param {string} context.exactBuild Exact build.
     * @param {string} context.overlayName Name of the staged artifact.
     * @param {object} context.report Build report, with its `reportSha256`.
     * @param {string} context.sourceDirectory Directory holding the staged files.
     * @param {object[]} context.staged Staged overlay rows.
     * @param {object} context.options Build options; `installOverlay` false skips installation and
     * `replaceOverlay` true replaces rather than revises.
     * @returns {Promise<?object>} The overlay manifest, marked `reused` when nothing changed, or null when not
     * installed.
     */
    async #InstallOverlay({
        shaderTarget,
        toolTarget,
        exactBuild,
        overlayName,
        report,
        sourceDirectory,
        staged,
        options,
    })
    {
        const overlays = options.overlays ?? this.#overlays;

        if (!overlays || options.installOverlay === false)
        {
            return null;
        }

        // The BUILD stays in the name; the builder version and report hash come
        // out of it. A shader set translated against build 3430261 is only valid
        // for that build's sources, so two builds are two overlays and one index
        // cannot hold both. A rebuild of the SAME build is not a second thing -
        // it is this overlay, later - so it revises rather than piling up
        // `webgl2-3430261-b7-9f2c1a` beside `webgl2-3430261-b8-1d40ff` and
        // leaving every reader to work out which one means "the WebGL2 shaders".
        //
        // Identical output revises to nothing, which is what retired the
        // reuse-if-the-report-hash-matches special case that used to live here:
        // the payloads are content-addressed now, so equal rows mean equal bytes
        // and the store can answer it.
        const installName = `${shaderTarget.overlay}-${exactBuild}`;
        const importOptions = {
            target: toolTarget.id,
            game: toolTarget.game,
            provider: toolTarget.provider,
            name: installName,
            mode: "override",
            builds: [ exactBuild ],
            sourceDirectory,
            entries: staged,
            provenance: {
                kind: "shader-build",
                shaderTarget: shaderTarget.id,
                artifact: overlayName,
                builder: { _type: this.constructor.className, version: BuilderVersion },
                reportSha256: report.reportSha256,
            },
        };

        if (options.replaceOverlay === true)
        {
            return overlays.Replace(importOptions);
        }

        const result = await overlays.Revise(importOptions);

        return result.revised === false
            ? utils.freezeData({ ...result, reused: true })
            : result;
    }

    /**
     * Lazily imports and caches the backend format adapter: the package's `formatExport` named export.
     *
     * @returns {Promise<object>} The format adapter.
     * @throws {TypeError} When the adapter has no `buildEffect` or `inspect`.
     */
    async #LoadFormat()
    {
        if (!this.#format)
        {
            const module = await import(this.#formatPackage);

            this.#format = module[this.#formatExport];
        }

        if (typeof this.#format?.buildEffect !== "function"
            || typeof this.#format?.inspect !== "function")
        {
            throw new TypeError(
                `${this.#formatPackage} must expose buildEffect and inspect`,
            );
        }

        return this.#format;
    }

}

function normalizeProgress(value)
{
    if (value === undefined || value === null)
    {
        return async () => {};
    }

    if (typeof value !== "function")
    {
        throw new TypeError("Shader builder onProgress must be a function or null");
    }

    return async (event) => value(utils.freezeData(event));
}

function serializeProgressError(error)
{
    return {
        name: error?.name ?? "Error",
        message: error?.message ?? String(error),
    };
}

function normalizeQualificationLevel(value, minimum)
{
    const levels = [ "package", "structural", "native-hlslcc" ];
    const level = String(value ?? minimum).trim().toLowerCase();
    const required = String(minimum).trim().toLowerCase();

    if (!levels.includes(level))
    {
        throw new Error(
            `Unsupported shader qualification level ${level}; `
            + "expected package, structural, or native-hlslcc",
        );
    }

    if (levels.indexOf(level) < levels.indexOf(required))
    {
        throw new Error(
            `Shader qualification ${level} cannot weaken target requirement ${required}`,
        );
    }

    return level;
}

function qualificationMeets(qualification, required)
{
    if (!qualification?.ok)
    {
        return false;
    }

    if (required === "package")
    {
        return true;
    }

    if (required === "structural")
    {
        return [ "structural", "native-hlslcc" ].includes(qualification.level);
    }

    return qualification.level === "native-hlslcc"
        && qualification.nativeComparison?.ok === true;
}

function validatePackageProvenance(result, expected)
{
    const info = result?.info;
    const identity = info?.sourceIdentity;
    const embeddedPath = identity?.logicalPath ?? identity?.filePath;

    if (!result?.bytes || !info)
    {
        throw new Error("Shader format result is missing package bytes or INFO provenance");
    }

    if (info.sourcePath !== expected.sourcePath
        || info.outputPath !== expected.outputPath)
    {
        throw new Error("Shader format result does not match source/output package identity");
    }

    if (!identity
        || embeddedPath !== expected.sourceIdentity.logicalPath
        || identity.byteLength !== expected.sourceIdentity.byteLength
        || identity.md5 !== expected.sourceIdentity.md5)
    {
        throw new Error("Shader format result does not match embedded source provenance");
    }
}

function validateSourceIdentity(source, shaderTarget, exactBuild, targets)
{
    const target = targets.RequireLibrary(shaderTarget.target, "shader");

    if (source.target !== target.id
        || source.game !== target.game
        || source.provider !== target.provider
        || String(source.build) !== exactBuild
        || (source.client ?? null) !== target.client)
    {
        throw new Error(
            `Shader source identity does not match ${target.id}/${exactBuild}: `
            + `${source.target}/${source.game}/${source.provider}/${source.build}/${source.client}`,
        );
    }
}

/**
 * Compares a stored translation marker with this build's, ignoring when it was
 * written: a clock moving is not a reason to translate 1,074 shaders again.
 */
function sameTranslationMarker(stored, current)
{
    return Boolean(stored)
        && Object.keys(current).every((key) => stored[key] === current[key]);
}

/**
 * Copies an installed overlay's own files beside the build that made them.
 *
 * An overlay is now a manifest and an index; its payloads are in the shared
 * store. So the artifact worth keeping beside a build report is those two files,
 * and a build directory that carries them can be installed by copying rather
 * than by re-importing from staged output.
 */
async function CopyOverlayFiles(overlay, destination)
{
    if (!overlay?.directory)
    {
        return null;
    }

    await fs.mkdir(destination, { recursive: true });

    for (const name of [ "overlay.json", overlay.indexFile ])
    {
        if (!name) continue;

        await fs.copyFile(
            path.join(overlay.directory, name),
            path.join(destination, name),
        );
    }

    return destination;
}

/**
 * Names the backend a translated payload was produced for, taken from the
 * output tree rather than declared separately so the two cannot disagree.
 *
 * `effect.webgl2` gives `webgl2`. If the output tree is ever renamed to say
 * which source tree it came from - `effect.dx11.webgpu` - the payload suffix
 * becomes `dx11.webgpu` with it, at no cost here.
 *
 * @throws {Error} When the target's output profile gives no usable suffix.
 */
function translatedPayloadSuffix(shaderTarget)
{
    const profile = String(shaderTarget?.outputProfile ?? "").trim().toLowerCase();
    const suffix = profile.replace(/^effect\./u, "");

    if (!suffix || !/^[a-z0-9][a-z0-9._-]*$/u.test(suffix))
    {
        throw new Error(`Shader target has no usable output profile: ${profile}`);
    }

    return suffix;
}

function requireContentIdentity(resolution)
{
    if (!resolution?.record?.checksum
        || resolution.record.uncompressedSize === null
        || resolution.record.uncompressedSize === undefined)
    {
        throw new Error(
            `Shader source lacks declared size/MD5 identity: ${resolution?.logicalPath}`,
        );
    }
}

function normalizeRequestedTiers(value)
{
    if (value === undefined || value === null)
    {
        return null;
    }

    if (!Array.isArray(value) || !value.length)
    {
        throw new TypeError("Shader qualityTiers must be a non-empty array");
    }

    return [ ...new Set(value.map((tier) =>
        String(tier).toLowerCase().replace(/^sm_/u, ""))) ];
}

async function runConcurrent(values, concurrencyValue, worker)
{
    const concurrency = normalizeConcurrency(concurrencyValue);

    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () =>
    {
        while (cursor < values.length)
        {
            const index = cursor++;

            await worker(values[index], index);
        }
    });

    await Promise.all(workers);
}

function normalizeConcurrency(value)
{
    const concurrency = Number(value);

    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64)
    {
        throw new TypeError(`Invalid shader build concurrency: ${value}`);
    }

    return concurrency;
}

async function publishDirectory(stageDirectory, finalDirectory, options)
{
    if (!await exists(finalDirectory))
    {
        await fs.mkdir(path.dirname(finalDirectory), { recursive: true });
        await fs.rename(stageDirectory, finalDirectory);
        return finalDirectory;
    }

    if (options.reuse)
    {
        try
        {
            const report = JSON.parse(await fs.readFile(
                path.join(finalDirectory, "build-report.json"),
                "utf8",
            ));

            if (report.reportSha256 === options.reportSha256)
            {
                await fs.rm(stageDirectory, { recursive: true, force: true });
                return finalDirectory;
            }
        }
        catch
        {
            // Explicit overwrite remains available for an unrelated directory.
        }
    }

    if (!options.overwrite)
    {
        throw new Error(`Shader output already exists: ${finalDirectory}`);
    }

    const backupDirectory = `${finalDirectory}.backup-${crypto.randomUUID()}`;

    await fs.rename(finalDirectory, backupDirectory);

    try
    {
        await fs.rename(stageDirectory, finalDirectory);
        await fs.rm(backupDirectory, { recursive: true, force: true });
        return finalDirectory;
    }
    catch (error)
    {
        if (!await exists(finalDirectory) && await exists(backupDirectory))
        {
            await fs.rename(backupDirectory, finalDirectory);
        }

        throw error;
    }
}

function hash(algorithm, bytes)
{
    return crypto.createHash(algorithm).update(bytes).digest("hex");
}

function safeJoin(root, relativePath)
{
    const resolvedRoot = path.resolve(root);
    const result = path.resolve(resolvedRoot, ...String(relativePath).split("/"));
    const relative = path.relative(resolvedRoot, result);

    if (relative.startsWith("..") || path.isAbsolute(relative))
    {
        throw new Error(`Shader staging path escaped its root: ${result}`);
    }

    return result;
}

async function exists(filePath)
{
    try
    {
        await fs.access(filePath);
        return true;
    }
    catch (error)
    {
        if (error?.code === "ENOENT")
        {
            return false;
        }

        throw error;
    }
}
