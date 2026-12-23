import { CjsToolShaderBuilder } from "./CjsToolShaderBuilder.js";

/** Node orchestration for browser-complete WebGPU effect conversion. */
export class CjsToolShaderBuilderWebgpu extends CjsToolShaderBuilder
{

    /** Written as `_type` into every report and overlay this builder produces. */
    static className = "CjsToolShaderBuilderWebgpu";

    /**
     * Specializes the shared shader pipeline for the effect.webgpu profile and the
     * runtime WebGPU format.
     *
     * @param {object} [options={}] Builder configuration, as `CjsToolShaderBuilder` takes it; the backend and format
     * package are fixed to WebGPU.
     */
    constructor(options = {})
    {
        super({
            ...options,
            backend: "webgpu",
            formatPackage: "@carbonenginejs/runtime/resource/formats/webgpu",
            formatExport: "CjsWebgpuFormat",
        });
    }

}
