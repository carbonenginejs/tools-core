import { Worker } from "node:worker_threads";

/**
 * Answers Black files as `?format=json` bodies on a worker thread, so a large file's decode and serialisation leave
 * the service's event loop free: `data.black` takes about six seconds, which on the service's own thread held every
 * other request. Each body is the one `CjsToolBlack.readJson` and `JSON.stringify` give on the calling thread, byte for
 * byte. The worker is made on the first answer and kept; it holds the process open only while an answer is due, so an
 * idle one never keeps a process alive. Answers run in it one at a time.
 */
export class CjsToolBlackJsonWorker
{

    /** @type {Worker|null} The worker, or null before the first answer and after it exits. */
    #worker = null;

    /** @type {Map<number, {resolve: Function, reject: Function}>} The answers in progress, by message id. */
    #pending = new Map();

    /** The next message id. */
    #next = 0;

    /**
     * A Black file's `?format=json` body, or the reader's message for a file it cannot read.
     *
     * @param {ArrayBufferView} bytes The Black file; copied into the worker.
     * @returns {Promise<{body: Uint8Array}|{error: string}>} The UTF-8 body (a JSON document and a newline), or the
     *   reader's message.
     * @throws {Error} When the worker fails or exits while the answer is in progress.
     */
    Answer(bytes)
    {
        const id = this.#next++;
        const copy = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();

        return new Promise((resolve, reject) =>
        {
            this.#pending.set(id, { resolve, reject });
            const worker = this.#Worker();
            worker.ref();
            worker.postMessage({ id, bytes: copy }, [ copy.buffer ]);
        });
    }

    /**
     * The worker, made on first use.
     *
     * @returns {Worker} The worker.
     */
    #Worker()
    {
        if (this.#worker !== null) return this.#worker;

        const worker = new Worker(new URL("./blackJsonWorker.js", import.meta.url));
        worker.on("message", ({ id, body, error }) =>
        {
            const pending = this.#pending.get(id);
            this.#pending.delete(id);
            if (this.#pending.size === 0) worker.unref();
            pending.resolve(error === undefined ? { body } : { error });
        });
        // A worker that dies (out of memory on a huge file) fails the answers it held; the next answer makes another.
        worker.on("error", cause => this.#Fail(worker, cause));
        worker.on("exit", code => this.#Fail(worker, new Error(`The format=json worker exited with code ${code}.`)));

        this.#worker = worker;
        return worker;
    }

    /**
     * Fails the answers a worker held when it fails or exits, once, and forgets it.
     *
     * @param {Worker} worker The worker that failed.
     * @param {Error} cause Why.
     * @returns {void}
     */
    #Fail(worker, cause)
    {
        if (this.#worker !== worker) return;
        this.#worker = null;
        for (const pending of this.#pending.values()) pending.reject(cause);
        this.#pending.clear();
    }
}
