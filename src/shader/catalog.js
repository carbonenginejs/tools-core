import { CjsToolIndexEntry } from "../indexing/CjsToolIndexEntry.js";
import { CjsToolShaderTargetRegistry } from "./CjsToolShaderTargetRegistry.js";

/**
 * Builds a deterministic exact-build source inventory for one shader target.
 * Only index entries the target supports are kept, each with its planned
 * output path and storage record.
 *
 * @param {object} [options={}] Inventory inputs.
 * @param {string} options.shaderTarget Shader target identifier.
 * @param {string|number} options.build Exact build the entries come from.
 * @param {Array<CjsToolIndexEntry|object>} options.indexEntries Index entries of that build.
 * @param {?(string|number|Date)} [options.generatedAt=null] Generation time, stored as an ISO string.
 * @param {CjsToolShaderTargetRegistry} [options.shaderTargets=new CjsToolShaderTargetRegistry()] Registry the shader
 * target is looked up in.
 * @returns {Readonly<object>} The `carbon.shader-target-catalog` inventory.
 * @throws {TypeError} When `indexEntries` is not an array, or the timestamp is invalid.
 * @throws {Error} When the shader target is unknown, or no entry matches it.
 */
export function buildShaderTargetCatalog(
{
    shaderTarget,
    build,
    indexEntries,
    generatedAt = null,
    shaderTargets = new CjsToolShaderTargetRegistry(),
} = {})
{
    if (!Array.isArray(indexEntries))
    {
        throw new TypeError("Shader target catalog indexEntries must be an array");
    }

    const target = shaderTargets.Get(shaderTarget);
    const matching = indexEntries
        .map((entry) => CjsToolIndexEntry.from(entry))
        .filter((entry) => target.SupportsSourcePath(entry.logicalPath));

    if (!matching.length)
    {
        throw new Error(`Shader target ${target.id} has no matching source resources`);
    }

    const plan = target.CreateCatalog(matching.map((entry) => entry.logicalPath), { build });
    const records = new Map(matching.map((entry) => [ entry.logicalPath, entry ]));
    const entries = plan.entries.map((entry) =>
    {
        const record = records.get(entry.sourcePath);

        return Object.freeze({
            sourcePath: entry.sourcePath,
            plannedOutputPath: entry.outputPath,
            storagePath: record.location,
            checksum: record.checksum,
            uncompressedSize: record.uncompressedSize,
            compressedSize: record.compressedSize,
        });
    });

    return Object.freeze({
        schema: "carbon.shader-target-catalog",
        version: 1,
        generatedAt: generatedAt === null ? null : normalizeTimestamp(generatedAt),
        status: "source-inventory",
        shaderTarget: plan.id,
        target: plan.target,
        game: plan.game,
        provider: plan.provider,
        client: plan.client,
        build: plan.build,
        sourceProfile: plan.sourceProfile,
        outputProfile: plan.outputProfile,
        sourceFamilies: plan.sourceFamilies,
        selectionPolicy: plan.selectionPolicy,
        qualificationPolicy: plan.qualificationPolicy,
        overlay: plan.overlay,
        sourceCount: entries.length,
        entries: Object.freeze(entries),
    });
}

function normalizeTimestamp(value)
{
    const date = new Date(value);

    if (!Number.isFinite(date.getTime()))
    {
        throw new TypeError(`Invalid shader catalog timestamp: ${value}`);
    }

    return date.toISOString();
}
