import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { LoadToolEnv } from "../env.js";

/** The environment variable a user sets to move every tool at once. */
export const CACHE_ROOT_VARIABLE = "CJS_TOOL_CACHE";

/** Cache path relative to the directory containing the package. */
export const DEFAULT_CACHE_SEGMENTS = Object.freeze([ ".cache", "tool-core" ]);

const PACKAGE_DIRECTORY = fileURLToPath(new URL("../..", import.meta.url));
const DEFAULT_CACHE_DIRECTORY = path.join(PACKAGE_DIRECTORY, "..", ...DEFAULT_CACHE_SEGMENTS);

/**
 * Resolves the shared cache root. An explicit directory wins, followed by
 * `CJS_TOOL_CACHE` from the environment or .env. The default stays beside
 * the package so launching a tool from another directory reuses the cache.
 *
 * @param {string} [directory] Explicit root.
 * @param {object} [options={}] Test overrides.
 * @param {object} [options.env] Environment to read without loading .env.
 * @returns {string} Absolute cache path.
 */
export function resolveCacheRoot(directory, options = {})
{
    if (!options.env) LoadToolEnv();

    const env = options.env ?? process.env;
    const explicit = NormalizeDirectory(directory);

    if (explicit) return path.resolve(explicit);

    const configured = NormalizeDirectory(env[CACHE_ROOT_VARIABLE]);

    if (configured) return path.resolve(configured);

    return DEFAULT_CACHE_DIRECTORY;
}

/**
 * Checks a resolved cache path against the package-relative default.
 *
 * @param {string} resolved Resolved cache root.
 * @returns {boolean} Whether the path names the default cache.
 */
export function isDefaultCacheRoot(resolved)
{
    return path.resolve(resolved) === DEFAULT_CACHE_DIRECTORY;
}

function NormalizeDirectory(value)
{
    if (value === undefined || value === null) return null;

    const text = String(value).trim();

    return text.length ? text : null;
}
