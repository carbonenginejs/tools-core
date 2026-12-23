const BooleanOptions = new Set([
    "addressed-redirects",
    "all",
    "audio-individual-media",
    "help",
    "indexes",
    "no-audio-auto-prepare",
    "no-cache",
    "no-sde-auto-prepare",
    "prefetch-refresh",
    "refresh",
    "sde-auto-prepare",
    "sof-full",
]);

/**
 * Parses `--key:value`, `--key=value`, and `--key value` CLI options.
 *
 * Keys are converted from kebab-case to camelCase. A bare `--key` is `true`
 * when it is a known boolean option or the next value is another option or
 * absent; otherwise it takes the next value. A later option replaces an
 * earlier one of the same key. Anything not starting with `--` is collected
 * in `_`.
 *
 * @param {Array<string>} values Command-line arguments, without the node
 *   executable and script.
 * @returns {{_: Array<string>} & Record<string, (string|boolean|Array<string>)>}
 *   Positional arguments in `_`, and each option by camelCase key.
 * @throws {Error} When an option has an empty key, such as `--=value`.
 */
export function parseArguments(values)
{
    const args = { _: [] };

    for (let index = 0; index < values.length; index++)
    {
        const value = values[index];

        if (!value.startsWith("--"))
        {
            args._.push(value);
            continue;
        }

        const option = value.slice(2);
        const separator = option.search(/[:=]/u);
        const rawKey = separator === -1 ? option : option.slice(0, separator);
        let item = separator === -1 ? true : option.slice(separator + 1);

        if (separator === -1
            && !BooleanOptions.has(rawKey)
            && values[index + 1] !== undefined
            && !values[index + 1].startsWith("--"))
        {
            item = values[++index];
        }

        if (!rawKey)
        {
            throw new Error(`Invalid option: ${value}`);
        }

        const key = rawKey.replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());

        args[key] = item;
    }

    return args;
}
