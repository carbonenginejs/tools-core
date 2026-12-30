import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { CjsToolPayloadCheck } from "../cache/CjsToolPayloadCheck.js";
import { resolveDataRoot } from "../cache/resolveDataRoot.js";

import { resFileAddress } from "@carbonenginejs/runtime/utils/resfile";

import { CjsToolIndexEntry } from "./CjsToolIndexEntry.js";
import { formatJsonIndex, parseIndexGroupNamed } from "./CjsToolIndexGroup.js";
import { createPathMatcher } from "./pathMatcher.js";
import * as utils from "../utils.js";
import { normalizeTargetId } from "../target/CjsToolTarget.js";

/** @typedef {import("./CjsToolIndexGraph.js").CjsToolIndexResolution} CjsToolIndexResolution */
/** @typedef {import("./CjsToolIndexGroup.js").CjsToolIndexGroup} CjsToolIndexGroup */
/** @typedef {import("../utils.js").JsonValue} JsonValue */

/**
 * An overlay's `overlay.json` manifest plus the directory it lives in, as the
 * store's import and revision methods return it (deep-frozen).
 *
 * @typedef {object} CjsToolIndexOverlayManifest
 * @property {string} directory The overlay directory.
 * @property {string} schema `carbon.resource-overlay`.
 * @property {number} version Manifest version.
 * @property {string} target Target id.
 * @property {string} game Game name.
 * @property {string} provider Provider id.
 * @property {string} name Overlay name.
 * @property {string} mode `fallback` or `override`.
 * @property {ReadonlyArray<string>} builds Exact builds the overlay applies
 *   to, or `*` for any.
 * @property {string} storageKind `persistent-overlay` or `remote-overlay`.
 * @property {string} indexFile Index file name inside the directory.
 * @property {string|null} payloadDirectory Mirrored payload folder of a
 *   `logical-path` overlay, otherwise null.
 * @property {string|null} payloadLayout `logical-path` or `content-address`;
 *   null for a remote overlay.
 * @property {number} [revision] Revision, from 1; local overlays only.
 * @property {Array<object>} [history] Superseded revisions; local overlays
 *   only.
 * @property {string} [baseUrl] Payload base URL; remote overlays only.
 * @property {number} rowCount Number of index rows.
 * @property {number|null} byteLength Total payload bytes; null for a remote
 *   overlay.
 * @property {object|null} provenance Caller-supplied record of what produced
 *   the overlay.
 */

/**
 * How one backend's stored translations were produced: named fields the
 * caller defines, such as `builder` and `qualification`, plus the
 * `updatedAt` time the store stamps when it writes the marker.
 *
 * @typedef {Object<string, JsonValue>} CjsToolIndexTranslationMarker
 */

const ManifestSchema = "carbon.resource-overlay";
const ManifestVersion = 1;
const TranslationMarkerSchema = "carbon.translation-markers";

/**
 * How a persistent overlay stores its payloads.
 *
 * `logical-path` mirrors `res:/a/b.fx` at `<overlay>/res/a/b.fx`. It is the
 * original layout and its defect is that the stored name says nothing about the
 * contents: edit the file and every row about it is unchanged, so the payload
 * has no identity anything can compare. That is what makes such an overlay
 * `local-exact`: nothing can prove its payload unchanged, and absence of proof
 * must never present as sameness.
 *
 * `content-address` stores the same bytes under the game's own address,
 * `<shard>/<path-fnv1>_<content-md5>`, in one store shared by every target and
 * every overlay. Three things follow, and they are the whole point:
 *
 *  - the payload becomes `hash-safe`, so staleness can prove it unchanged;
 *  - two overlays naming the same bytes name one file, which is what lets the
 *    overlays of different targets stop being separate copies; and
 *  - the address changes only when the bytes change, so an HTTP route over it
 *    can be immutable and truthful at the same time.
 *
 * Both layouts are read. Only `content-address` is written, and
 * `cjs-overlay-migrate` moves the ones already on disk.
 */
const PayloadLayouts = Object.freeze([ "logical-path", "content-address" ]);
const DefaultPayloadLayout = "content-address";

/**
 * The shared payload store, named and shaped exactly as an installed client
 * names its own. It sits at the DATA root rather than the cache root because an
 * overlay payload cannot be re-downloaded: losing it costs the fact, not a
 * download.
 */
const PayloadStoreDirectory = "ResFiles";

/** Persistent target-specific resource overlays stored outside disposable caches. */
export class CjsToolIndexOverlayStore
{

    /**
     * Anchors persistent overlay discovery and import beneath one resolved data
     * directory.
     *
     * Overlays live under `<directory>/games/<target>/overlays/<name>`; the
     * shared content-addressed payload store is `<directory>/ResFiles`.
     *
     * @param {string} [directory] Explicit data root. Defaults to CJS_TOOL_DATA
     *   or the package's data.local directory.
     */
    constructor(directory)
    {
        this.directory = resolveDataRoot(directory);
        this.payloadStore = path.join(this.directory, PayloadStoreDirectory);
        Object.freeze(this);
    }

    /**
     * Gets one deterministic persistent overlay directory.
     *
     * @param {string} targetValue Target id.
     * @param {string} nameValue Overlay name; lower-cased.
     * @returns {string} Absolute `<directory>/games/<target>/overlays/<name>`.
     * @throws {TypeError} When the target id or overlay name is invalid.
     * @throws {Error} When the joined path escapes the data root.
     */
    GetOverlayDirectory(targetValue, nameValue)
    {
        const target = normalizeTargetId(targetValue);
        const name = normalizeOverlayName(nameValue);

        return safeJoin(this.directory, "games", target, "overlays", name);
    }

    /**
     * Opens every compatible overlay for one exact target build.
     *
     * Overlay directories are visited in name order; hidden ones are skipped,
     * and so are disabled overlays and those whose builds exclude this one.
     *
     * @param {string} targetValue Target id.
     * @param {string|number} buildValue Exact build.
     * @param {object} [expected={}] Selection and identity checks.
     * @param {Array<string>} [expected.names] Only these overlays; all when
     *   absent.
     * @param {string} [expected.game] Game each manifest must name.
     * @param {string} [expected.provider] Provider each manifest must name.
     * @param {string} [expected.buildRef] Build reference recorded on each
     *   overlay; defaults to the build.
     * @param {string|null} [expected.client] Client recorded on each overlay.
     * @returns {Promise<ReadonlyArray<CjsToolIndexOverlay>>} The opened
     *   overlays; empty when the target has no overlay directory.
     * @throws {TypeError} When the target, build or names are invalid.
     * @throws {Error} When a manifest is unsupported or does not match, or an
     *   index row count differs from its manifest.
     */
    async OpenTarget(targetValue, buildValue, expected = {})
    {
        const target = normalizeTargetId(targetValue);
        const build = utils.normalizeExactBuild(buildValue, {
            message: `Persistent overlays require an exact build: ${buildValue}`,
        });
        const selectedNames = expected.names === undefined
            ? null
            : new Set(normalizeOverlayNames(expected.names));
        const directory = safeJoin(this.directory, "games", target, "overlays");
        let entries;

        try
        {
            entries = await fs.readdir(directory, { withFileTypes: true });
        }
        catch (error)
        {
            if (error?.code === "ENOENT")
            {
                return Object.freeze([]);
            }

            throw error;
        }

        const overlays = [];

        for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name)))
        {
            if (!entry.isDirectory() || entry.name.startsWith(".")
                || (selectedNames && !selectedNames.has(entry.name)))
            {
                continue;
            }

            const overlay = await this.#OpenOverlay(
                safeJoin(directory, entry.name),
                target,
                build,
                expected,
            );

            if (overlay)
            {
                overlays.push(overlay);
            }
        }

        return Object.freeze(overlays);
    }

    /**
     * Imports validated payloads and a resfileindex-style manifest transactionally.
     *
     * Everything is staged in a hidden sibling directory and renamed into
     * place at the end; on failure the stage is removed.
     *
     * @param {object} options Overlay to create.
     * @param {string} options.target Target id.
     * @param {string} options.name Overlay name.
     * @param {string} [options.mode="fallback"] `fallback` or `override`.
     * @param {string} options.game Game name.
     * @param {string} options.provider Provider id.
     * @param {Array<string|number>} [options.builds=["*"]] Exact builds, or `*`.
     * @param {Array<CjsToolIndexEntry|object>} options.entries `res:/` entries
     *   whose `location` is the source file under `sourceDirectory`; an entry
     *   may carry an `address` to store a derived payload under.
     * @param {string} options.sourceDirectory Directory holding the source
     *   files.
     * @param {string} [options.layout="content-address"] `content-address` or
     *   `logical-path`.
     * @param {string} [options.indexFile] Index file name; defaults to
     *   `resfileindex.json` for `content-address`, `resfileindex.txt`
     *   otherwise.
     * @param {object|null} [options.provenance=null] Record of what produced
     *   the overlay.
     * @returns {Promise<CjsToolIndexOverlayManifest>} The written manifest and
     *   directory.
     * @throws {TypeError} When an identity field, build, entry list or file
     *   name is invalid.
     * @throws {Error} When the overlay already exists, an entry is not `res:/`
     *   or repeats a path, or a payload fails its address, size or md5 check.
     */
    async Import(options)
    {
        const target = normalizeTargetId(options?.target);
        const name = normalizeOverlayName(options?.name);
        const mode = normalizeOverlayMode(options?.mode ?? "fallback");
        const game = normalizeRequiredText(options?.game, "overlay game");
        const provider = normalizeOverlayName(options?.provider);
        const builds = normalizeBuilds(options?.builds ?? [ "*" ]);
        const entries = normalizeImportEntries(options?.entries);
        const sourceDirectory = path.resolve(normalizeRequiredText(
            options?.sourceDirectory,
            "overlay source directory",
        ));
        const layout = normalizePayloadLayout(options?.layout ?? DefaultPayloadLayout);
        const overlayDirectory = this.GetOverlayDirectory(target, name);
        const parentDirectory = path.dirname(overlayDirectory);
        const importDirectory = safeJoin(
            parentDirectory,
            `.${name}.import-${crypto.randomUUID()}`,
        );

        if (await exists(overlayDirectory))
        {
            throw new Error(`Persistent overlay already exists: ${overlayDirectory}`);
        }

        await fs.mkdir(importDirectory, { recursive: true });

        try
        {
            const { records, byteLength } = await this.#WritePayloads({
                entries,
                sourceDirectory,
                layout,
                importDirectory,
            });
            const manifest = {
                schema: ManifestSchema,
                version: ManifestVersion,
                target,
                game,
                provider,
                name,
                mode,
                builds,
                storageKind: "persistent-overlay",
                indexFile: normalizeIndexFile(options?.indexFile, layout),
                payloadDirectory: layout === "logical-path" ? "res" : null,
                payloadLayout: layout,
                revision: 1,
                history: [],
                rowCount: records.length,
                byteLength,
                provenance: options?.provenance ?? null,
            };

            await this.#WriteIndex(
                importDirectory,
                manifest.indexFile,
                records,
                CreateIndexHeader(manifest),
            );
            await fs.writeFile(
                safeJoin(importDirectory, "overlay.json"),
                `${JSON.stringify(manifest, null, 2)}\n`,
                "utf8",
            );
            await fs.mkdir(parentDirectory, { recursive: true });
            await fs.rename(importDirectory, overlayDirectory);

            return utils.freezeData({
                directory: overlayDirectory,
                ...manifest,
            });
        }
        catch (error)
        {
            await fs.rm(importDirectory, { recursive: true, force: true });
            throw error;
        }
    }

    /**
     * Records a new revision of one overlay under the SAME name.
     *
     * This is the difference between an overlay and a build artifact. A shader
     * set rebuilt against a newer client is not a new thing to be filed beside
     * the old one - it is the same overlay, later. Naming it
     * `webgl2-3430261-b7-9f2c1a` said the opposite, and every consumer then had
     * to reconstruct which of those names meant "the WebGL2 shaders" by reading
     * the suffixes. The name is now the human one and the varying parts are
     * revision metadata, which is what makes an overlay re-runnable: apply the
     * same declaration twice and the second run is a no-op rather than a second
     * overlay.
     *
     * Idempotence is decided by the index rows, and it can be decided only
     * because the payloads are content-addressed: identical rows mean identical
     * bytes. A `logical-path` overlay cannot answer the question at all, so it
     * must be migrated before it can be revised.
     *
     * An overlay that does not exist yet is imported. A revision always writes
     * the `content-address` layout and records the superseded revision in
     * `history`.
     *
     * @param {object} options Overlay declaration, as `Import` takes it.
     *   `mode`, `builds`, `game` and `provider` default to the current
     *   manifest's.
     * @returns {Promise<CjsToolIndexOverlayManifest>} The manifest and
     *   directory, with `revised` true when a new revision was written and
     *   false when nothing changed (absent when the overlay was imported).
     * @throws {Error} When the overlay is remote or stored by logical path, or
     *   any import check fails.
     */
    async Revise(options)
    {
        const target = normalizeTargetId(options?.target);
        const name = normalizeOverlayName(options?.name);
        const overlayDirectory = this.GetOverlayDirectory(target, name);

        if (!await exists(overlayDirectory))
        {
            return this.Import(options);
        }

        const manifestPath = safeJoin(overlayDirectory, "overlay.json");
        const current = JSON.parse(await fs.readFile(manifestPath, "utf8"));

        if ((current.storageKind ?? "persistent-overlay") !== "persistent-overlay")
        {
            throw new Error(`Overlay ${name} is not stored locally`);
        }

        if (normalizePayloadLayout(current.payloadLayout ?? "logical-path") !== "content-address")
        {
            throw new Error(
                `Overlay ${name} stores payloads by logical path and cannot be revised; `
                + "migrate it with cjs-overlay-migrate first",
            );
        }

        const entries = normalizeImportEntries(options?.entries);
        const sourceDirectory = path.resolve(normalizeRequiredText(
            options?.sourceDirectory,
            "overlay source directory",
        ));
        const stageDirectory = safeJoin(
            path.dirname(overlayDirectory),
            `.${name}.revise-${crypto.randomUUID()}`,
        );

        await fs.mkdir(stageDirectory, { recursive: true });

        try
        {
            const { records, byteLength } = await this.#WritePayloads({
                entries,
                sourceDirectory,
                layout: "content-address",
                importDirectory: stageDirectory,
            });
            const currentIndexPath = safeJoin(
                overlayDirectory,
                normalizeSafeFileName(current.indexFile, "overlay index file"),
            );
            const currentIndexText = await fs.readFile(currentIndexPath, "utf8");

            // Compare ROWS, not the file. A generated index carries a header
            // saying when it was made, so two identical sets of shaders produce
            // two different files, and "has anything changed" must not be
            // answered by asking whether the clock moved.
            const currentGroup = parseIndexGroupNamed(current.indexFile, currentIndexText, {
                kind: "resfileindex-overlay",
                name,
                root: "res",
                sourceUrl: `local-overlay://${target}/${name}/${current.indexFile}`,
                cachePath: null,
                cacheHit: true,
            });
            const revision = normalizeRevision(current.revision);
            const mode = options?.mode === undefined
                ? normalizeOverlayMode(current.mode)
                : normalizeOverlayMode(options.mode);
            const builds = options?.builds === undefined
                ? normalizeBuilds(current.builds)
                : normalizeBuilds(options.builds);
            const unchanged = sameRows(currentGroup.entries, records)
                && mode === normalizeOverlayMode(current.mode)
                && sameBuilds(builds, normalizeBuilds(current.builds));

            if (unchanged)
            {
                await fs.rm(stageDirectory, { recursive: true, force: true });

                return utils.freezeData({
                    ...current,
                    directory: overlayDirectory,
                    revision,
                    revised: false,
                });
            }

            const manifest = {
                ...current,
                schema: ManifestSchema,
                version: ManifestVersion,
                target,
                name,
                mode,
                builds,
                game: options?.game === undefined
                    ? current.game
                    : normalizeRequiredText(options.game, "overlay game"),
                provider: options?.provider === undefined
                    ? current.provider
                    : normalizeOverlayName(options.provider),
                storageKind: "persistent-overlay",
                indexFile: normalizeIndexFile(options?.indexFile, "content-address"),
                payloadDirectory: null,
                payloadLayout: "content-address",
                revision: revision + 1,
                history: [
                    ...normalizeHistory(current.history),
                    {
                        revision,
                        mode: normalizeOverlayMode(current.mode),
                        builds: [ ...normalizeBuilds(current.builds) ],
                        rowCount: current.rowCount,
                        byteLength: current.byteLength,
                        indexChecksum: crypto.createHash("md5")
                            .update(currentIndexText).digest("hex"),
                        provenance: current.provenance ?? null,
                        supersededAt: new Date().toISOString(),
                    },
                ],
                rowCount: records.length,
                byteLength,
                provenance: options?.provenance ?? current.provenance ?? null,
            };

            await this.#WriteIndex(
                stageDirectory,
                manifest.indexFile,
                records,
                CreateIndexHeader(manifest),
            );
            await fs.writeFile(
                safeJoin(stageDirectory, "overlay.json"),
                `${JSON.stringify(manifest, null, 2)}\n`,
                "utf8",
            );

            // The overlay directory now holds exactly what it needs and nothing
            // machine-specific, so it can be copied somewhere else and work.
            if (current.indexFile !== manifest.indexFile)
            {
                await fs.rm(safeJoin(stageDirectory, current.indexFile), { force: true });
            }

            await this.#SwapDirectory(stageDirectory, overlayDirectory, name);

            return utils.freezeData({
                directory: overlayDirectory,
                ...manifest,
                revised: true,
            });
        }
        catch (error)
        {
            await fs.rm(stageDirectory, { recursive: true, force: true });
            throw error;
        }
    }

    /**
     * Rewrites one `logical-path` overlay into the shared content-addressed
     * store, keeping its name, mode, builds and provenance.
     *
     * Payload writes are additive and idempotent, so an interrupted run costs a
     * re-hash rather than an overlay: the store either already holds the address
     * or does not, and nothing is removed. The mirrored `res/` tree is left
     * behind for the caller to delete once it is satisfied, because the whole
     * point of the data root is that it holds what cannot be re-downloaded.
     *
     * Without `apply: true` nothing is written and the plan is returned.
     *
     * @param {object} options Overlay to migrate.
     * @param {string} options.target Target id.
     * @param {string} options.name Overlay name.
     * @param {string|null} [options.renameTo] New overlay name; keeps the name
     *   when absent.
     * @param {boolean} [options.apply] Writes the migration; otherwise only
     *   plans it.
     * @returns {Promise<{target: string, name: string, renameTo: string, layout: string, indexFile: string, rowCount: number, alreadyMigrated: boolean, written: number, reused: number, byteLength: number, applied: boolean, directory?: string, retiredPayloadDirectory?: (string|null)}>}
     *   The deep-frozen plan; once applied it also names the destination
     *   directory and where the mirrored payload tree was moved.
     * @throws {Error} When the overlay is remote, holds translated payloads by
     *   logical path, references a payload that is not stored, or the rename
     *   target already exists.
     */
    async Migrate(options)
    {
        const target = normalizeTargetId(options?.target);
        const name = normalizeOverlayName(options?.name);
        const renameTo = options?.renameTo === undefined || options.renameTo === null
            ? name
            : normalizeOverlayName(options.renameTo);
        const overlayDirectory = this.GetOverlayDirectory(target, name);
        const manifestPath = safeJoin(overlayDirectory, "overlay.json");
        const current = JSON.parse(await fs.readFile(manifestPath, "utf8"));
        const layout = normalizePayloadLayout(current.payloadLayout ?? "logical-path");

        if ((current.storageKind ?? "persistent-overlay") !== "persistent-overlay")
        {
            throw new Error(`Overlay ${name} is not stored locally`);
        }

        // A translated set cannot be RE-ADDRESSED here, only rebuilt. Its
        // payloads belong at their SOURCE's address with the backend appended,
        // and the source md5 is not recoverable from the output - it is in the
        // index for the build these were translated against. Self-addressing
        // them would mint the second identity the scheme exists to avoid, and it
        // would look like it had worked. Rebuilding is cheap; a wrong address is
        // not.
        //
        // Re-INDEXING one is fine, and is not the same operation: the rows are
        // already correct and only the file they are written in changes.
        if (layout === "logical-path" && isTranslatedOverlay(current.provenance))
        {
            throw new Error(
                `Overlay ${name} holds translated payloads `
                + `(${describeTranslation(current.provenance)}); `
                + "rebuild it rather than migrating it",
            );
        }

        const payloadDirectory = safeJoin(
            overlayDirectory,
            normalizeSafeFileName(current.payloadDirectory ?? "res", "overlay payload directory"),
        );
        const indexPath = safeJoin(
            overlayDirectory,
            normalizeSafeFileName(current.indexFile, "overlay index file"),
        );
        const group = parseIndexGroupNamed(
            current.indexFile,
            await fs.readFile(indexPath, "utf8"),
            {
                kind: "resfileindex-overlay",
                name,
                root: "res",
                sourceUrl: `local-overlay://${target}/${name}/${current.indexFile}`,
                cachePath: null,
                cacheHit: true,
            },
        );
        const destination = renameTo === name
            ? overlayDirectory
            : this.GetOverlayDirectory(target, renameTo);

        if (destination !== overlayDirectory && await exists(destination))
        {
            throw new Error(
                `Cannot rename overlay ${name} to ${renameTo}: an overlay of that name `
                + "already exists. Two build-pinned sets cannot share one name; keep them "
                + "apart or revise one into the other deliberately.",
            );
        }

        const plan = {
            target,
            name,
            renameTo,
            layout,
            indexFile: current.indexFile,
            rowCount: group.count,

            // Migrated means BOTH: payloads addressed by content, and an index
            // that carries a header. An overlay moved before the JSON index
            // existed has the first and not the second, and is still work to do.
            alreadyMigrated: layout === "content-address"
                && current.indexFile === normalizeIndexFile(null, layout),
            written: 0,
            reused: 0,
            byteLength: 0,
        };

        if (plan.alreadyMigrated && destination === overlayDirectory)
        {
            return utils.freezeData({ ...plan, applied: false });
        }

        const records = [];

        for (const record of group.entries)
        {
            // An addressed payload keeps the address it has. Re-deriving one
            // here would be wrong for anything DERIVED: a translated payload is
            // addressed by its source with a backend suffix, and re-hashing it
            // would quietly replace that with a self-address - the exact second
            // identity the scheme exists to prevent. Nothing here knows what a
            // row was derived from, so nothing here may re-address it. When the
            // payloads are already addressed this is a re-index and no more.
            if (layout === "content-address")
            {
                const stored = this.#ResolveStoredPayload(record);
                const info = await statOrNull(stored);

                if (!info)
                {
                    throw new Error(
                        `Overlay ${name} references a payload that is not stored: `
                        + record.location,
                    );
                }

                plan.byteLength += info.size;
                plan.reused += 1;
                records.push(record);
                continue;
            }

            const bytes = await fs.readFile(safeJoin(payloadDirectory, record.location));
            const checksum = crypto.createHash("md5").update(bytes).digest("hex");
            const migrated = new CjsToolIndexEntry({
                logicalPath: record.logicalPath,
                location: resFileAddress(record.logicalPath, checksum),
                checksum,
                uncompressedSize: bytes.byteLength,
                compressedSize: bytes.byteLength,
                binaryOperation: record.binaryOperation,
            });

            if (options?.apply === true)
            {
                if (await this.#StorePayload(migrated, bytes))
                {
                    plan.written += 1;
                }
                else
                {
                    plan.reused += 1;
                }
            }

            plan.byteLength += bytes.byteLength;
            records.push(migrated);
        }

        if (options?.apply !== true)
        {
            return utils.freezeData({ ...plan, applied: false });
        }

        records.sort((left, right) => left.logicalPath.localeCompare(right.logicalPath));

        const stageDirectory = safeJoin(
            path.dirname(overlayDirectory),
            `.${renameTo}.migrate-${crypto.randomUUID()}`,
        );

        await fs.mkdir(stageDirectory, { recursive: true });

        try
        {
            const manifest = {
                ...current,
                schema: ManifestSchema,
                version: ManifestVersion,
                name: renameTo,
                storageKind: "persistent-overlay",
                indexFile: normalizeIndexFile(null, "content-address"),
                payloadDirectory: null,
                payloadLayout: "content-address",
                revision: normalizeRevision(current.revision),
                history: normalizeHistory(current.history),
                rowCount: records.length,
                byteLength: plan.byteLength,
            };

            await this.#WriteIndex(
                stageDirectory,
                manifest.indexFile,
                records,
                CreateIndexHeader(manifest),
            );
            await fs.writeFile(
                safeJoin(stageDirectory, "overlay.json"),
                `${JSON.stringify(manifest, null, 2)}\n`,
                "utf8",
            );

            // The mirrored tree comes along rather than being deleted. Its bytes
            // are in the shared store and verified by then, so this is not
            // insurance against loss - it is that a data-root directory is not
            // something a migration gets to remove on the user's behalf.
            const retiredName = layout === "logical-path"
                ? `retired-${path.basename(payloadDirectory)}`
                : null;

            if (retiredName && await exists(payloadDirectory))
            {
                await fs.rename(payloadDirectory, safeJoin(stageDirectory, retiredName));
            }

            await this.#SwapDirectory(stageDirectory, destination, renameTo, overlayDirectory);

            return utils.freezeData({
                ...plan,
                applied: true,
                directory: destination,
                retiredPayloadDirectory: retiredName
                    ? safeJoin(destination, retiredName)
                    : null,
            });
        }
        catch (error)
        {
            const retired = safeJoin(stageDirectory, `retired-${path.basename(payloadDirectory)}`);

            if (await exists(retired) && !await exists(payloadDirectory))
            {
                await fs.rename(retired, payloadDirectory);
            }

            await fs.rm(stageDirectory, { recursive: true, force: true });
            throw error;
        }
    }

    /**
     * Copies one import's payloads into their stored positions and returns the
     * index records that name them.
     *
     * Each source file is hashed and checked against its entry. A
     * `logical-path` import copies it under `<importDirectory>/res`; a
     * `content-address` import writes it to the shared store.
     *
     * @param {object} options Payloads to write.
     * @param {Array<{entry: CjsToolIndexEntry, address: (string|null)}>} options.entries
     *   Normalized entries, each with an optional stored address.
     * @param {string} options.sourceDirectory Directory holding the source
     *   files.
     * @param {string} options.layout `logical-path` or `content-address`.
     * @param {string} options.importDirectory Staging directory.
     * @returns {Promise<{records: ReadonlyArray<CjsToolIndexEntry>, byteLength: number}>}
     *   The stored records sorted by logical path, and their total size.
     * @throws {Error} When a source file is missing or fails its address, size
     *   or md5 check.
     */
    async #WritePayloads({ entries, sourceDirectory, layout, importDirectory })
    {
        const payloadDirectory = layout === "logical-path"
            ? safeJoin(importDirectory, "res")
            : null;
        const records = [];
        let byteLength = 0;

        if (payloadDirectory)
        {
            await fs.mkdir(payloadDirectory, { recursive: true });
        }

        for (const { entry, address } of entries)
        {
            const sourcePath = safeJoin(sourceDirectory, entry.location);
            const bytes = await fs.readFile(sourcePath);
            const checksum = crypto.createHash("md5").update(bytes).digest("hex");
            const sourceRecord = new CjsToolIndexEntry({
                logicalPath: entry.logicalPath,
                location: entry.location,
                checksum: entry.checksum ?? checksum,
                uncompressedSize: entry.uncompressedSize ?? bytes.byteLength,
                compressedSize: entry.compressedSize ?? bytes.byteLength,
            });

            validateContentAddress(sourceRecord);
            const record = new CjsToolIndexEntry({
                logicalPath: sourceRecord.logicalPath,
                location: layout === "logical-path"
                    ? sourceRecord.relativePath
                    : address ?? resFileAddress(sourceRecord.logicalPath, sourceRecord.checksum),
                checksum: sourceRecord.checksum,
                uncompressedSize: sourceRecord.uncompressedSize,
                compressedSize: sourceRecord.compressedSize,
                binaryOperation: sourceRecord.binaryOperation,
            });

            CjsToolPayloadCheck.validateBytes(bytes, record, record.logicalPath);

            if (payloadDirectory)
            {
                const targetPath = safeJoin(payloadDirectory, record.location);

                await fs.mkdir(path.dirname(targetPath), { recursive: true });
                await fs.copyFile(sourcePath, targetPath);
            }
            else
            {
                // A derived payload's address names its SOURCE, so the same
                // address legitimately holds different bytes when the converter
                // changes. Only a self-addressed payload can be assumed already
                // correct because it is there.
                await this.#StorePayload(record, bytes, { overwrite: Boolean(address) });
            }

            records.push(record);
            byteLength += bytes.byteLength;
        }

        records.sort((left, right) => left.logicalPath.localeCompare(right.logicalPath));

        return { records: Object.freeze(records), byteLength };
    }

    /**
     * Writes one payload into the shared content-addressed store, reporting
     * whether it had to.
     *
     * An address names its own contents, so a file already there is already
     * correct and re-writing it would be pure I/O. The write goes through a
     * unique temporary name so two overlays importing the same bytes at once
     * cannot see a half-written file.
     *
     * @param {CjsToolIndexEntry|object} record Record whose `location` is the
     *   stored address.
     * @param {Uint8Array} bytes Payload bytes.
     * @param {object} [options={}] Write options.
     * @param {boolean} [options.overwrite] Replaces a payload already stored at
     *   the address.
     * @returns {Promise<boolean>} True when the payload was written, false
     *   when it was already there.
     */
    async #StorePayload(record, bytes, options = {})
    {
        const storedPath = this.#ResolveStoredPayload(record);

        if (options.overwrite !== true && await exists(storedPath))
        {
            return false;
        }

        const temporaryPath = `${storedPath}.${crypto.randomUUID()}.part`;

        await fs.mkdir(path.dirname(storedPath), { recursive: true });
        await fs.writeFile(temporaryPath, bytes);

        try
        {
            await fs.rename(temporaryPath, storedPath);
        }
        catch (error)
        {
            await fs.rm(temporaryPath, { force: true });

            if (await exists(storedPath))
            {
                return false;
            }

            throw error;
        }

        return true;
    }

    /**
     * Writes one overlay's index in whichever format its file name names.
     *
     * The comma-separated form stays for anything that has to look like a client
     * installation. What this package GENERATES is written as JSON, because a
     * generated index has things to say about itself - the build it came from,
     * the converter and version that produced it, when - that the game's format
     * has nowhere to put. Those facts previously lived only in the manifest
     * beside it, which meant an index handed to anyone on its own arrived
     * anonymous.
     *
     * @param {string} directory Directory to write in.
     * @param {string} indexFile Index file name; `.json` selects the JSON form.
     * @param {Iterable<CjsToolIndexEntry>} records Index rows.
     * @param {object} header JSON index header; unused for comma-separated
     *   text.
     * @returns {Promise<string>} The text written.
     */
    async #WriteIndex(directory, indexFile, records, header)
    {
        const text = String(indexFile).toLowerCase().endsWith(".json")
            ? formatJsonIndex(records, header)
            : `${records.map(formatIndexEntry).join("\n")}\n`;

        await fs.writeFile(safeJoin(directory, indexFile), text, "utf8");

        return text;
    }

    /**
     * Answers whether a derived payload is already stored under this address.
     *
     * This is what lets a rebuild skip work. A translated payload's address is
     * its SOURCE's address plus a backend suffix, and the source address is
     * derivable from the index row alone - no download, no read - so "have I
     * already translated exactly these bytes" is answerable before fetching
     * anything.
     *
     * @param {string} address Game address, `<shard>/<path-fnv1>_<md5>`, with
     *   an optional derived suffix.
     * @returns {Promise<boolean>} True when the shared store holds a payload at
     *   the address.
     * @throws {Error} When the address is malformed or its shard does not match
     *   its hash.
     */
    async HasStoredPayload(address)
    {
        return exists(safeJoin(this.payloadStore, normalizeStoredAddress(address)));
    }

    /**
     * Reads one stored payload by address.
     *
     * @param {string} address Game address, with an optional derived suffix.
     * @returns {Promise<Buffer>} The stored bytes.
     * @throws {Error} When the address is malformed or nothing is stored there.
     */
    async ReadStoredPayload(address)
    {
        return fs.readFile(safeJoin(this.payloadStore, normalizeStoredAddress(address)));
    }

    /**
     * How each backend's stored translations were produced, so a later build can
     * tell whether reusing them is safe.
     *
     * A translated payload is a pure function of its input bytes and whatever
     * produced it. The input cannot change without changing the address, so the
     * only free part is the producer - and it is the same for every payload
     * sharing a suffix. This is therefore one record per backend rather than one
     * per file.
     *
     * It is written as named fields rather than a packed string. Someone opening
     * this file is trying to work out why a build did or did not rebuild, and
     * `"b0.1.0+structural"` requires reading this source to decode.
     *
     * @returns {Promise<Record<string, CjsToolIndexTranslationMarker>>} Markers keyed by backend
     *   suffix; empty when the marker file does not exist.
     * @throws {SyntaxError} When the marker file is not valid JSON.
     */
    async ReadTranslationMarkers()
    {
        try
        {
            const document = JSON.parse(
                await fs.readFile(this.#TranslationMarkerPath(), "utf8"),
            );

            return document?.backends ?? {};
        }
        catch (error)
        {
            if (error?.code === "ENOENT")
            {
                return {};
            }

            throw error;
        }
    }

    /**
     * Records how one backend's stored translations were just produced.
     *
     * The marker replaces that backend's previous one and is stamped with
     * `updatedAt`; other backends' markers are kept.
     *
     * @param {string} suffix Backend suffix, such as `webgpu`.
     * @param {CjsToolIndexTranslationMarker} marker Named fields describing the producer.
     * @returns {Promise<Record<string, CjsToolIndexTranslationMarker>>} Every backend's marker after
     *   the write, deep-frozen.
     */
    async WriteTranslationMarker(suffix, marker)
    {
        const backends = {
            ...await this.ReadTranslationMarkers(),
            [ String(suffix) ]: { ...marker, updatedAt: new Date().toISOString() },
        };
        const document = {
            schema: TranslationMarkerSchema,
            version: 1,
            note: "Records what produced the translated payloads stored beside their "
                + "sources here, so a build can tell whether reusing them is safe. "
                + "A build reuses a backend's payloads when it matches every field "
                + "below except updatedAt. To force translation again, build with "
                + "--rebuild, or delete that backend's entry.",
            backends,
        };

        await fs.mkdir(this.payloadStore, { recursive: true });
        await fs.writeFile(
            this.#TranslationMarkerPath(),
            `${JSON.stringify(document, null, 2)}\n`,
            "utf8",
        );

        return utils.freezeData(backends);
    }

    /**
     * The marker sits at the store root, where no shard directory can collide.
     *
     * @returns {string} Absolute path of `translations.json` in the payload
     *   store.
     */
    #TranslationMarkerPath()
    {
        return path.join(this.payloadStore, "translations.json");
    }

    /**
     * Locates one payload in the shared store without letting a row escape it.
     *
     * @param {CjsToolIndexEntry|object} record Record whose `location` is the
     *   stored address.
     * @returns {string} Absolute payload path in the shared store.
     * @throws {Error} When the path escapes the store or the record is invalid.
     */
    #ResolveStoredPayload(record)
    {
        return safeJoin(this.payloadStore, CjsToolIndexEntry.from(record).location);
    }

    /**
     * Puts a staged overlay in place, restoring the old one if it cannot.
     *
     * The directory being retired is first renamed to a hidden backup, the
     * stage is renamed to the destination, and the backup is then removed.
     *
     * @param {string} stageDirectory Staged overlay directory.
     * @param {string} destination Where the overlay goes.
     * @param {string} name Overlay name, used for the backup's name.
     * @param {string} [retire=destination] Existing directory the stage
     *   replaces; differs from `destination` when the overlay is renamed.
     * @returns {Promise<void>}
     */
    async #SwapDirectory(stageDirectory, destination, name, retire = destination)
    {
        const backupDirectory = safeJoin(
            path.dirname(destination),
            `.${name}.backup-${crypto.randomUUID()}`,
        );
        const hadPrevious = await exists(retire);

        await fs.mkdir(path.dirname(destination), { recursive: true });

        if (hadPrevious)
        {
            await fs.rename(retire, backupDirectory);
        }

        try
        {
            await fs.rename(stageDirectory, destination);
        }
        catch (error)
        {
            if (hadPrevious)
            {
                await fs.rename(backupDirectory, retire);
            }

            throw error;
        }

        if (hadPrevious)
        {
            await fs.rm(backupDirectory, { recursive: true, force: true });
        }
    }

    /**
     * Transactionally replaces one explicitly named persistent overlay.
     *
     * The replacement is imported under a temporary name, renamed, and swapped
     * in; the old overlay is restored if the swap fails. An overlay that does
     * not exist yet is imported.
     *
     * @param {object} options Overlay declaration, as `Import` takes it.
     * @returns {Promise<CjsToolIndexOverlayManifest>} The new manifest and
     *   directory, with `replaced` true when an overlay was replaced.
     * @throws {Error} When the import or the swap fails.
     */
    async Replace(options)
    {
        const target = normalizeTargetId(options?.target);
        const name = normalizeOverlayName(options?.name);
        const overlayDirectory = this.GetOverlayDirectory(target, name);

        if (!await exists(overlayDirectory))
        {
            return this.Import(options);
        }

        const suffix = crypto.randomUUID().toLowerCase();
        const temporaryName = `${name}-replace-${suffix}`;
        const replacement = await this.Import({
            ...options,
            name: temporaryName,
        });
        const replacementDirectory = replacement.directory;
        const backupDirectory = safeJoin(
            path.dirname(overlayDirectory),
            `.${name}.backup-${suffix}`,
        );

        try
        {
            const manifestPath = safeJoin(replacementDirectory, "overlay.json");
            const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));

            manifest.name = name;
            if (String(manifest.indexFile).toLowerCase().endsWith(".json"))
            {
                const indexPath = safeJoin(replacementDirectory, manifest.indexFile);
                const index = JSON.parse(await fs.readFile(indexPath, "utf8"));

                index.overlay = name;
                await fs.writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
            }

            await fs.writeFile(
                manifestPath,
                `${JSON.stringify(manifest, null, 2)}\n`,
                "utf8",
            );
            await fs.rename(overlayDirectory, backupDirectory);

            try
            {
                await fs.rename(replacementDirectory, overlayDirectory);
            }
            catch (error)
            {
                await fs.rename(backupDirectory, overlayDirectory);
                throw error;
            }

            await fs.rm(backupDirectory, { recursive: true, force: true });

            return utils.freezeData({
                ...replacement,
                directory: overlayDirectory,
                name,
                replaced: true,
            });
        }
        catch (error)
        {
            await fs.rm(replacementDirectory, { recursive: true, force: true });

            if (await exists(backupDirectory) && !await exists(overlayDirectory))
            {
                await fs.rename(backupDirectory, overlayDirectory);
            }

            throw error;
        }
    }

    /**
     * Registers a remote resfileindex-style fallback without copying payloads.
     *
     * Writes only `overlay.json` and a comma-separated `resfileindex.txt`;
     * payloads are fetched from `baseUrl` when read.
     *
     * @param {object} options Overlay to register.
     * @param {string} options.target Target id.
     * @param {string} options.name Overlay name.
     * @param {string} [options.mode="fallback"] `fallback` or `override`.
     * @param {string} options.game Game name.
     * @param {string} options.provider Provider id.
     * @param {Array<string|number>} [options.builds=["*"]] Exact builds, or `*`.
     * @param {Array<CjsToolIndexEntry|object>} options.entries `res:/` entries
     *   whose `location` is relative to `baseUrl`; each needs a checksum and
     *   an uncompressed size.
     * @param {string} options.baseUrl HTTP(S) payload base URL without
     *   credentials, query or fragment.
     * @param {object|null} [options.provenance=null] Record of what produced
     *   the overlay.
     * @returns {Promise<CjsToolIndexOverlayManifest>} The written manifest and
     *   directory.
     * @throws {TypeError} When an identity field, build, entry list or base URL
     *   is invalid.
     * @throws {Error} When the overlay already exists, or an entry lacks a
     *   checksum or size or has a mismatched content address.
     */
    async ImportRemote(options)
    {
        const target = normalizeTargetId(options?.target);
        const name = normalizeOverlayName(options?.name);
        const mode = normalizeOverlayMode(options?.mode ?? "fallback");
        const game = normalizeRequiredText(options?.game, "overlay game");
        const provider = normalizeOverlayName(options?.provider);
        const builds = normalizeBuilds(options?.builds ?? [ "*" ]);
        const entries = normalizeImportEntries(options?.entries)
            .map(({ entry }) => entry)
            .sort((left, right) => left.logicalPath.localeCompare(right.logicalPath));
        const baseUrl = normalizeRemoteBaseUrl(options?.baseUrl);
        const overlayDirectory = this.GetOverlayDirectory(target, name);
        const parentDirectory = path.dirname(overlayDirectory);
        const importDirectory = safeJoin(
            parentDirectory,
            `.${name}.import-${crypto.randomUUID()}`,
        );

        if (entries.some((entry) => !entry.checksum))
        {
            throw new Error("Remote overlay entries require payload checksums");
        }

        // The composed index writes each row's size, and a client's RemoteFileCache rejects a download whose size
        // differs from it, an absent size reading as 0 (blue/src/RemoteFileCache.cpp:206-209, :372).
        if (entries.some((entry) => entry.uncompressedSize === null))
        {
            throw new Error("Remote overlay entries require payload sizes");
        }

        for (const entry of entries)
        {
            validateContentAddress(entry);
        }

        if (await exists(overlayDirectory))
        {
            throw new Error(`Persistent overlay already exists: ${overlayDirectory}`);
        }

        await fs.mkdir(importDirectory, { recursive: true });

        try
        {
            const manifest = {
                schema: ManifestSchema,
                version: ManifestVersion,
                target,
                game,
                provider,
                name,
                mode,
                builds,
                storageKind: "remote-overlay",
                baseUrl,
                indexFile: "resfileindex.txt",
                payloadDirectory: null,
                payloadLayout: null,
                rowCount: entries.length,
                byteLength: null,
                provenance: options?.provenance ?? null,
            };
            const indexText = `${entries.map(formatIndexEntry).join("\n")}\n`;

            await fs.writeFile(
                safeJoin(importDirectory, manifest.indexFile),
                indexText,
                "utf8",
            );
            await fs.writeFile(
                safeJoin(importDirectory, "overlay.json"),
                `${JSON.stringify(manifest, null, 2)}\n`,
                "utf8",
            );
            await fs.mkdir(parentDirectory, { recursive: true });
            await fs.rename(importDirectory, overlayDirectory);

            return utils.freezeData({
                directory: overlayDirectory,
                ...manifest,
            });
        }
        catch (error)
        {
            await fs.rm(importDirectory, { recursive: true, force: true });
            throw error;
        }
    }

    /**
     * Validates an overlay manifest and index before opening an immutable
     * build-compatible view. Disabled manifests return no overlay before index
     * loading; an omitted enabled field keeps the overlay active.
     *
     * @param {string} directory Overlay directory.
     * @param {string} target Normalized target id.
     * @param {string} build Exact build.
     * @param {object} expected Identity checks and recorded build identity, as
     *   `OpenTarget` takes them.
     * @returns {Promise<CjsToolIndexOverlay|null>} The overlay, or null when it
     *   is disabled or excludes the build.
     * @throws {Error} When the manifest is unsupported or does not match, or
     *   the index row count differs from the manifest.
     */
    async #OpenOverlay(directory, target, build, expected)
    {
        const manifestPath = safeJoin(directory, "overlay.json");
        const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));

        validateManifest(manifest, target, expected, path.basename(directory));

        // Exclude disabled manifests before loading any index or composing inheritance.
        if (manifest.enabled === false)
        {
            return null;
        }

        if (!manifest.builds.includes("*") && !manifest.builds.includes(build))
        {
            return null;
        }

        const storageKind = manifest.storageKind ?? "persistent-overlay";
        const payloadLayout = storageKind === "persistent-overlay"
            ? normalizePayloadLayout(manifest.payloadLayout ?? "logical-path")
            : null;
        const indexPath = safeJoin(directory, manifest.indexFile);
        const payloadDirectory = payloadLayout === "logical-path"
            ? safeJoin(directory, manifest.payloadDirectory)
            : payloadLayout === "content-address"
                ? this.payloadStore
                : null;
        const indexText = await fs.readFile(indexPath, "utf8");
        const group = parseIndexGroupNamed(manifest.indexFile, indexText, {
            kind: "resfileindex-overlay",
            name: manifest.name,
            root: "res",
            sourceUrl: `local-overlay://${target}/${manifest.name}/${manifest.indexFile}`,
            cachePath: null,
            cacheHit: true,
        });

        if (group.count !== manifest.rowCount)
        {
            throw new Error(
                `Overlay ${manifest.name} row count mismatch: `
                + `expected ${manifest.rowCount}, received ${group.count}`,
            );
        }

        return new CjsToolIndexOverlay({
            ...manifest,
            storageKind,
            payloadLayout,
            buildRef: expected.buildRef ?? build,
            build,
            client: expected.client ?? null,
            directory,
            payloadDirectory,
            group,
        });
    }

}

/** One opened persistent or remote overlay and its immutable resource index. */
export class CjsToolIndexOverlay
{

    #payloadDirectory = "";

    /**
     * Freezes an opened overlay's identity, provenance, index, and
     * payload-location contract.
     *
     * @param {object} options Validated manifest fields plus the opened state.
     * @param {string} options.schema Manifest schema.
     * @param {number} options.version Manifest version.
     * @param {string} options.target Target id.
     * @param {string} options.game Game name.
     * @param {string} options.provider Provider id.
     * @param {string} options.buildRef Build reference the overlay was opened
     *   for.
     * @param {string} options.build Exact build.
     * @param {string|null} options.client Client id, or null.
     * @param {string} options.name Overlay name.
     * @param {string} options.mode `fallback` or `override`.
     * @param {string} options.storageKind `persistent-overlay`,
     *   `remote-overlay` or `generated-cache`.
     * @param {string} [options.indexFile] Index file name.
     * @param {string|null} [options.payloadLayout] `logical-path` or
     *   `content-address`.
     * @param {number} [options.revision] Revision; 1 when absent.
     * @param {Array<object>} [options.history] Superseded revisions.
     * @param {string|null} [options.baseUrl] Payload base URL of a remote
     *   overlay.
     * @param {Iterable<string>} options.builds Builds the overlay applies to.
     * @param {string} options.directory Overlay directory.
     * @param {CjsToolIndexGroup} options.group The overlay's parsed index.
     * @param {number} options.rowCount Number of index rows.
     * @param {number|null} options.byteLength Total payload bytes.
     * @param {object|null} options.provenance What produced the overlay.
     * @param {string|null} options.payloadDirectory Where local payloads are
     *   stored.
     * @throws {TypeError} When the revision or history is invalid.
     */
    constructor(options)
    {
        this.schema = options.schema;
        this.version = options.version;
        this.target = options.target;
        this.game = options.game;
        this.provider = options.provider;
        this.buildRef = options.buildRef;
        this.build = options.build;
        this.client = options.client;
        this.name = options.name;
        this.mode = options.mode;
        this.storageKind = options.storageKind;
        this.indexFile = options.indexFile ?? null;
        this.payloadLayout = options.payloadLayout ?? null;
        this.revision = normalizeRevision(options.revision);
        this.history = utils.freezeData(normalizeHistory(options.history));
        this.baseUrl = options.baseUrl ?? null;
        this.builds = Object.freeze([ ...options.builds ]);
        this.directory = options.directory;
        this.group = options.group;
        this.rowCount = options.rowCount;
        this.byteLength = options.byteLength;
        this.provenance = utils.freezeData(options.provenance);
        this.#payloadDirectory = options.payloadDirectory;
        Object.freeze(this);
    }

    /**
     * Resolves one overlay path without reading its payload.
     *
     * @param {string} logicalPath Logical path; `res:/` when it has no root.
     * @returns {CjsToolIndexResolution|null} The overlay resolution, or null
     *   when the overlay does not declare the path.
     * @throws {Error} When the path is empty or unsafe.
     */
    Resolve(logicalPath)
    {
        const record = this.group.Find(logicalPath);

        return record ? this.#CreateResolution(record) : null;
    }

    /**
     * Matches overlay paths with the same matcher contract as CjsToolIndexGraph.
     *
     * @param {string} pattern Path pattern.
     * @param {object} [options={}] Matcher options.
     * @param {string} [options.type="wildcard"] `wildcard`, `glob`, `exact` or
     *   `regex`.
     * @param {string} [options.flags] Regular-expression flags for `regex`.
     * @returns {ReadonlyArray<CjsToolIndexResolution>} Matches in index order,
     *   frozen.
     * @throws {Error} When the pattern or type is invalid.
     */
    Match(pattern, options = {})
    {
        const matcher = createPathMatcher(pattern, {
            type: options.type ?? "wildcard",
            defaultRoot: "res",
            flags: options.flags,
        });

        return Object.freeze(this.group.entries
            .filter((record) => matcher(record.logicalPath))
            .map((record) => this.#CreateResolution(record)));
    }

    /**
     * Reads one persistent overlay payload; it was validated when installed.
     *
     * @param {CjsToolIndexEntry|object} record The overlay record to read.
     * @returns {Promise<{bytes: Buffer, payloadPath: string}>} The frozen bytes
     *   and the file they came from.
     * @throws {Error} When the overlay is not stored locally, the path escapes
     *   the store, or the file cannot be read.
     */
    async Read(record)
    {
        if (this.storageKind !== "persistent-overlay")
        {
            throw new Error(`Overlay ${this.name} is not stored locally`);
        }

        const payloadPath = this.GetPayloadPath(record);
        const bytes = await fs.readFile(payloadPath);

        return Object.freeze({ bytes, payloadPath });
    }

    /**
     * Gets one payload path without allowing an index entry to escape the store.
     *
     * @param {CjsToolIndexEntry|object} record The overlay record.
     * @returns {string} Absolute payload path: under the mirrored payload
     *   folder for `logical-path`, in the shared store for `content-address`.
     * @throws {Error} When the overlay is not stored locally or the path
     *   escapes the store.
     */
    GetPayloadPath(record)
    {
        if (this.storageKind !== "persistent-overlay")
        {
            throw new Error(`Overlay ${this.name} is not stored locally`);
        }

        return safeJoin(this.#payloadDirectory, CjsToolIndexEntry.from(record).location);
    }

    /**
     * Projects an index record into the target-qualified resolution shape
     * consumed by readers.
     *
     * The source URL is the remote base URL joined with the location, or a
     * `generated-cache://` or `local-overlay://` URL naming the overlay.
     *
     * @param {CjsToolIndexEntry} record The overlay record.
     * @returns {CjsToolIndexResolution} The deep-frozen resolution, with
     *   `overlay`, `overlayMode` and `storageKind` set.
     */
    #CreateResolution(record)
    {
        return utils.freezeData({
            target: this.target,
            game: this.game,
            provider: this.provider,
            buildRef: this.buildRef,
            build: this.build,
            client: this.client,
            logicalPath: record.logicalPath,
            root: record.prefix,
            relativePath: record.relativePath,
            sourceUrl: this.storageKind === "remote-overlay"
                ? utils.joinUrl(this.baseUrl, record.location)
                : this.storageKind === "generated-cache"
                    ? `generated-cache://${this.target}/${this.name}/${record.location}`
                    : `local-overlay://${this.target}/${this.name}/${record.location}`,
            // A stored name that carries the contents is what "hash-safe" means.
            // A logical-path overlay has no such name, so it stays local-exact
            // and every consumer keeps treating it as changed.
            artifactKind: this.storageKind === "persistent-overlay"
                && this.payloadLayout !== "content-address"
                ? "local-exact"
                : "hash-safe",
            record,
            indexKind: this.group.kind,
            indexName: this.name,
            indexNames: [ this.name ],
            indexUrl: this.group.sourceUrl,
            indexUrls: [ this.group.sourceUrl ],
            indexLogicalPaths: [ null ],
            overlay: this.name,
            overlayMode: this.mode,
            storageKind: this.storageKind,
        });
    }

}

/**
 * Normalizes import entries, keeping any caller-supplied stored address.
 *
 * An entry may name the address its payload must be stored under. That is for
 * DERIVED payloads: a translated shader belongs beside the payload it was
 * translated from, under that payload's address with the backend appended, so
 * the caller - which is the only party that knows the source - supplies it.
 * Everything else is addressed by its own logical path and contents.
 */
function normalizeImportEntries(value)
{
    if (!Array.isArray(value) || value.length === 0)
    {
        throw new TypeError("Overlay import requires at least one resource entry");
    }

    const paths = new Set();

    return value.map((item) =>
    {
        const entry = CjsToolIndexEntry.from(item);

        if (entry.prefix !== "res")
        {
            throw new Error(`Overlay entry must use res:/: ${entry.logicalPath}`);
        }

        if (paths.has(entry.logicalPath))
        {
            throw new Error(`Duplicate overlay resource: ${entry.logicalPath}`);
        }

        paths.add(entry.logicalPath);
        return { entry, address: normalizeStoredAddress(item?.address) };
    });
}

/**
 * Validates a caller-supplied stored address, which must be a game address with
 * an optional suffix naming what derived it.
 */
function normalizeStoredAddress(value)
{
    if (value === undefined || value === null)
    {
        return null;
    }

    const address = String(value).trim().toLowerCase();

    if (!/^[a-f0-9]{2}\/[a-f0-9]{16}_[a-f0-9]{32}(?:\.[a-z0-9][a-z0-9._-]*)?$/u.test(address))
    {
        throw new Error(`Invalid overlay payload address: ${value}`);
    }

    if (address.slice(0, 2) !== address.slice(3, 5))
    {
        throw new Error(`Overlay payload address shard does not match its hash: ${value}`);
    }

    return address;
}

function validateContentAddress(entry)
{
    const fileName = path.posix.basename(entry.location);
    const match = fileName.match(/^([a-f0-9]{16})_([a-f0-9]{32})(?:\..*)?$/iu);

    if (!match)
    {
        return;
    }

    const expectedPathHash = fnv1(entry.logicalPath);
    const expectedChecksum = match[2].toLowerCase();

    if (match[1].toLowerCase() !== expectedPathHash)
    {
        throw new Error(`Invalid content-address path hash for ${entry.logicalPath}`);
    }

    if (entry.checksum && entry.checksum !== expectedChecksum)
    {
        throw new Error(`Invalid content-address checksum for ${entry.logicalPath}`);
    }
}

function fnv1(value)
{
    let hash = 0xcbf29ce484222325n;

    for (const byte of Buffer.from(value, "utf8"))
    {
        hash = BigInt.asUintN(64, hash * 0x100000001b3n);
        hash ^= BigInt(byte);
    }

    return hash.toString(16).padStart(16, "0");
}

function formatIndexEntry(entry)
{
    return [
        entry.logicalPath,
        entry.location,
        entry.checksum ?? "",
        entry.uncompressedSize ?? "",
        entry.compressedSize ?? "",
        entry.binaryOperation ?? "",
    ].join(",");
}

function validateManifest(manifest, target, expected, directoryName)
{
    if (manifest?.schema !== ManifestSchema || manifest?.version !== ManifestVersion)
    {
        throw new Error("Unsupported persistent overlay manifest");
    }

    if (normalizeTargetId(manifest.target) !== target)
    {
        throw new Error(`Overlay target mismatch: ${manifest.target}`);
    }

    if (manifest.enabled !== undefined && typeof manifest.enabled !== "boolean")
    {
        throw new TypeError("Overlay enabled must be a boolean");
    }

    manifest.name = normalizeOverlayName(manifest.name);
    manifest.provider = normalizeOverlayName(manifest.provider);
    manifest.mode = normalizeOverlayMode(manifest.mode);
    manifest.builds = normalizeBuilds(manifest.builds);

    if (manifest.name !== normalizeOverlayName(directoryName))
    {
        throw new Error(
            `Overlay manifest name does not match its directory: ${manifest.name}`,
        );
    }
    void normalizeSafeFileName(manifest.indexFile, "overlay index file");
    const storageKind = manifest.storageKind ?? "persistent-overlay";

    if (![ "persistent-overlay", "remote-overlay" ].includes(storageKind))
    {
        throw new Error(`Unsupported overlay storage kind: ${storageKind}`);
    }

    if (storageKind === "persistent-overlay")
    {
        manifest.payloadLayout = normalizePayloadLayout(manifest.payloadLayout ?? "logical-path");

        if (manifest.payloadLayout === "logical-path")
        {
            void normalizeSafeFileName(manifest.payloadDirectory, "overlay payload directory");
        }
        else if (manifest.payloadDirectory !== null && manifest.payloadDirectory !== undefined)
        {
            throw new Error(
                "A content-addressed overlay stores its payloads in the shared store, "
                + `not in ${manifest.payloadDirectory}`,
            );
        }

        manifest.revision = normalizeRevision(manifest.revision);
        manifest.history = normalizeHistory(manifest.history);
    }
    else
    {
        void normalizeRemoteBaseUrl(manifest.baseUrl);
    }

    if (!Number.isSafeInteger(manifest.rowCount) || manifest.rowCount < 1)
    {
        throw new Error("Overlay rowCount must be a positive integer");
    }

    if (manifest.byteLength !== null
        && (!Number.isSafeInteger(manifest.byteLength) || manifest.byteLength < 0))
    {
        throw new Error("Overlay byteLength must be a non-negative integer");
    }

    if (expected.game !== undefined && String(expected.game) !== manifest.game)
    {
        throw new Error(`Overlay game mismatch: ${manifest.game}`);
    }

    if (expected.provider !== undefined && String(expected.provider) !== manifest.provider)
    {
        throw new Error(`Overlay provider mismatch: ${manifest.provider}`);
    }
}

function normalizeBuilds(value)
{
    if (!Array.isArray(value) || value.length === 0)
    {
        throw new TypeError("Overlay builds must be a non-empty array");
    }

    return Object.freeze([ ...new Set(value.map((build) =>
    {
        const normalized = String(build).trim();

        if (normalized !== "*" && !utils.isExactBuild(normalized))
        {
            throw new TypeError(`Invalid overlay build: ${build}`);
        }

        return normalized;
    })) ]);
}

/**
 * Says whether an overlay's payloads were derived from other indexed payloads.
 *
 * Both spellings are accepted because both are on disk: the shader builder
 * records `kind: "shader-build"`, and the hand-placed sets that predate it
 * record the two profiles they translated between.
 */
function isTranslatedOverlay(provenance)
{
    return provenance?.kind === "shader-build"
        || Boolean(provenance?.sourceProfile && provenance?.targetProfile);
}

/** Says what a translated overlay was built from, in whichever terms it recorded. */
function describeTranslation(provenance)
{
    if (provenance?.sourceProfile && provenance?.targetProfile)
    {
        return `${provenance.sourceProfile} -> ${provenance.targetProfile}`;
    }

    return provenance?.shaderTarget
        ? `shader target ${provenance.shaderTarget}`
        : "no recorded source";
}

/**
 * Chooses an overlay's index file name.
 *
 * Content-addressed overlays are ours end to end and get the JSON form with its
 * header. A mirrored overlay keeps the game's comma-separated file, because the
 * point of that layout is to look like a client installation.
 */
function normalizeIndexFile(value, layout)
{
    if (value === undefined || value === null)
    {
        return layout === "content-address" ? "resfileindex.json" : "resfileindex.txt";
    }

    return normalizeSafeFileName(value, "overlay index file");
}

/** Builds the header a generated index carries about itself. */
function CreateIndexHeader(manifest)
{
    return {
        target: manifest.target,
        game: manifest.game,
        provider: manifest.provider,
        overlay: manifest.name,
        mode: manifest.mode,
        builds: [ ...manifest.builds ],
        revision: manifest.revision,
        payloadLayout: manifest.payloadLayout,
        payloadStore: PayloadStoreDirectory,
        generatedAt: new Date().toISOString(),
        producer: manifest.provenance ?? null,
    };
}

/** Compares two row sets on everything an index row actually asserts. */
function sameRows(left, right)
{
    if (left.length !== right.length)
    {
        return false;
    }

    const describe = (entry) => [
        entry.logicalPath,
        entry.location,
        entry.checksum ?? "",
        entry.uncompressedSize ?? "",
        entry.compressedSize ?? "",
        entry.binaryOperation ?? "",
    ].join(",");

    return left.map(describe).sort().join("\n") === right.map(describe).sort().join("\n");
}

function normalizePayloadLayout(value)
{
    const layout = String(value ?? "").trim().toLowerCase();

    if (!PayloadLayouts.includes(layout))
    {
        throw new Error(`Unsupported overlay payload layout: ${value}`);
    }

    return layout;
}

/** An overlay that predates revisions is revision 1, not revision zero. */
function normalizeRevision(value)
{
    if (value === undefined || value === null)
    {
        return 1;
    }

    if (!Number.isSafeInteger(value) || value < 1)
    {
        throw new TypeError(`Invalid overlay revision: ${value}`);
    }

    return value;
}

function normalizeHistory(value)
{
    if (value === undefined || value === null)
    {
        return [];
    }

    if (!Array.isArray(value))
    {
        throw new TypeError("Overlay history must be an array");
    }

    return value.map((item) => ({ ...item }));
}

function sameBuilds(left, right)
{
    return left.length === right.length
        && [ ...left ].sort().join(",") === [ ...right ].sort().join(",");
}

function normalizeOverlayName(value)
{
    const name = String(value ?? "").trim().toLowerCase();

    if (!/^[a-z0-9][a-z0-9._-]*$/u.test(name))
    {
        throw new TypeError(`Invalid overlay name: ${value}`);
    }

    return name;
}

function normalizeOverlayNames(value)
{
    if (!Array.isArray(value) || value.length === 0)
    {
        throw new TypeError("Persistent overlay names must be a non-empty array");
    }

    return [ ...new Set(value.map(normalizeOverlayName)) ];
}

function normalizeOverlayMode(value)
{
    const mode = String(value ?? "").trim().toLowerCase();

    if (![ "fallback", "override" ].includes(mode))
    {
        throw new TypeError(`Invalid overlay mode: ${value}`);
    }

    return mode;
}

function normalizeSafeFileName(value, label)
{
    const name = String(value ?? "").trim();

    if (!name || path.basename(name) !== name || name === "." || name === "..")
    {
        throw new TypeError(`Invalid ${label}: ${value}`);
    }

    return name;
}

function normalizeRequiredText(value, label)
{
    const text = String(value ?? "").trim();

    if (!text)
    {
        throw new TypeError(`${label} is required`);
    }

    return text;
}

function normalizeRemoteBaseUrl(value)
{
    const text = normalizeRequiredText(value, "overlay remote base URL");
    const url = new URL(text);

    if (![ "http:", "https:" ].includes(url.protocol)
        || url.username
        || url.password
        || url.search
        || url.hash)
    {
        throw new TypeError(`Invalid overlay remote base URL: ${value}`);
    }

    return url.href.replace(/\/+$/u, "");
}

function safeJoin(root, ...segments)
{
    const resolvedRoot = path.resolve(root);
    const result = path.resolve(resolvedRoot, ...segments);
    const relative = path.relative(resolvedRoot, result);

    if (relative.startsWith("..") || path.isAbsolute(relative))
    {
        throw new Error(`Overlay path escaped its root: ${result}`);
    }

    return result;
}

async function statOrNull(filePath)
{
    try
    {
        return await fs.stat(filePath);
    }
    catch (error)
    {
        if (error?.code === "ENOENT")
        {
            return null;
        }

        throw error;
    }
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
