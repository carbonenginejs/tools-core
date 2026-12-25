// The worker CjsToolBlackJsonWorker starts: each message's Black bytes come back as the ?format=json body, a JSON
// document and a newline in UTF-8, made by the same calls the service made on its own thread; a file the reader cannot
// read comes back as the reader's message.
import { parentPort } from "node:worker_threads";
import { CjsToolBlack } from "./CjsToolBlack.js";

parentPort.on("message", ({ id, bytes }) =>
{
    let text;
    try
    {
        text = `${JSON.stringify(CjsToolBlack.readJson(bytes))}\n`;
    }
    catch (error)
    {
        parentPort.postMessage({ id, error: error.message });

        return;
    }

    // TextEncoder gives the body its own buffer, so it can be handed over without a copy.
    const body = new TextEncoder().encode(text);
    parentPort.postMessage({ id, body }, [ body.buffer ]);
});
