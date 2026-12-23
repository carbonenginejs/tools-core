/** @typedef {import("./CjsToolAudioRepository.js").CjsToolAudioRepository} CjsToolAudioRepository */

/**
 * Supplies indexed audio-library paths to the generic prefetch executor.
 */
export class CjsToolAudioPrefetch
{

    #audio = null;

    /**
     * Binds prefetch operations to a facade capable of opening target audio
     * libraries.
     *
     * @param {object} [options={}] Prefetch services.
     * @param {CjsToolAudioRepository} options.audio Facade with `OpenTarget(target, build)`, such as
     * `CjsToolAudioRepository`.
     * @throws {TypeError} When `audio` cannot open target libraries.
     */
    constructor({ audio } = {})
    {
        if (!audio || typeof audio.OpenTarget !== "function")
        {
            throw new TypeError(
                "CjsToolAudioPrefetch audio must open target libraries",
            );
        }

        this.#audio = audio;
        this.name = "audio";
        Object.freeze(this);
    }

    /**
     * Resolves all indexed loose-media and bank paths for one exact build.
     * Only `app:/` and `res:/` paths are kept.
     *
     * @param {object} request Prefetch request.
     * @param {string} request.target Target identifier.
     * @param {string|number} request.build Exact build, or an alias such as `latest`.
     * @returns {Promise<string[]>} The indexed source paths.
     * @throws {TypeError} When the opened source has no `ListSourcePaths`.
     * @throws {Error} When the library has no indexed source paths.
     */
    async Resolve({ target, build })
    {
        const source = await this.#audio.OpenTarget(target, build);

        if (typeof source?.ListSourcePaths !== "function")
        {
            throw new TypeError(
                "Audio source must provide ListSourcePaths() for prefetch",
            );
        }

        const paths = source.ListSourcePaths().filter(
            path => /^(?:app|res):\//iu.test(path),
        );

        if (!paths.length)
        {
            throw new Error(
                `Audio library has no indexed source paths for ${target} build ${build}`,
            );
        }

        return paths;
    }

}
