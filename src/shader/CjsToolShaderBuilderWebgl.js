import { CjsToolShaderBuilder } from "./CjsToolShaderBuilder.js";

/** Node orchestration for browser-complete WebGL effect conversion. */
export class CjsToolShaderBuilderWebgl extends CjsToolShaderBuilder
{

    /** Written as `_type` into every report and overlay this builder produces. */
    static className = "CjsToolShaderBuilderWebgl";

    /**
     * Specializes the shared shader pipeline for the runtime WebGL format and
     * the effect.webgl2 output profile.
     *
     * @param {object} [options={}] Builder configuration, as `CjsToolShaderBuilder` takes it; the backend and format
     * package are fixed to WebGL.
     */
    constructor(options = {})
    {
        super({
            ...options,
            backend: "webgl",
            formatPackage: "@carbonenginejs/runtime/resource/formats/webgl",
            formatExport: "CjsWebglFormat",
        });
    }

}
