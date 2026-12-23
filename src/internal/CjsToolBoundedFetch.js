/** @typedef {import("../utils.js").JsonValue} JsonValue */

/** Stable internal failure emitted by the bounded network boundary. */
export class CjsToolBoundedFetchError extends Error
{

    /**
     * Creates a coded transport failure while retaining an optional underlying
     * cause.
     *
     * @param {string} code Stable failure code: `request_aborted`,
     *   `request_timeout`, `invalid_response` or `response_too_large`.
     * @param {string} message Human-readable message.
     * @param {object} [options={}] Error options.
     * @param {unknown} [options.cause] Underlying cause, passed to `Error`.
     */
    constructor(code, message, { cause = undefined } = {})
    {
        super(message, { cause });
        this.name = "CjsToolBoundedFetchError";
        this.code = code;
    }

}

/** Shared deadlines, cancellation, and streaming response limits for remote reads. */
export class CjsToolBoundedFetch
{

    /**
     * Runs asynchronous work behind a hard deadline and composed caller cancellation.
     *
     * The callback receives a signal that aborts when the deadline passes or
     * the caller's signal aborts; the returned promise rejects at that moment
     * even if the callback has not settled.
     *
     * @template T
     * @param {function(AbortSignal): (T|Promise<T>)} callback Work to run.
     * @param {object} [options={}] Deadline and cancellation.
     * @param {number} options.timeoutMs Deadline in milliseconds; a positive
     *   safe integer.
     * @param {AbortSignal} [options.signal] Caller cancellation.
     * @param {string} [options.label="Remote request"] Name used in error
     *   messages.
     * @returns {Promise<T>} The callback's result.
     * @throws {TypeError} When the callback is not a function, the timeout is
     *   invalid, or the signal is not an AbortSignal.
     * @throws {CjsToolBoundedFetchError} With `request_aborted` when the caller
     *   cancels, or `request_timeout` when the deadline passes.
     */
    static async run(callback, {
        timeoutMs,
        signal = undefined,
        label = "Remote request",
    } = {})
    {
        if (typeof callback !== "function")
        {
            throw new TypeError("Bounded fetch callback must be a function");
        }

        const timeout = CjsToolBoundedFetch.normalizeLimit(timeoutMs, "timeoutMs");

        if (signal !== undefined && !(signal instanceof AbortSignal))
        {
            throw new TypeError("Bounded fetch signal must be an AbortSignal");
        }

        if (signal?.aborted)
        {
            throw new CjsToolBoundedFetchError(
                "request_aborted",
                `${label} was cancelled`,
                { cause: signal.reason },
            );
        }

        const controller = new AbortController();
        let rejectBoundary;
        let settled = false;
        const boundary = new Promise((_resolve, reject) =>
        {
            rejectBoundary = reject;
        });
        const reject = error =>
        {
            if (settled)
            {
                return;
            }

            settled = true;
            rejectBoundary(error);
            controller.abort(error);
        };
        const onAbort = () => reject(new CjsToolBoundedFetchError(
            "request_aborted",
            `${label} was cancelled`,
            { cause: signal.reason },
        ));
        const timer = setTimeout(() => reject(new CjsToolBoundedFetchError(
            "request_timeout",
            `${label} timed out`,
        )), timeout);

        signal?.addEventListener("abort", onAbort, { once: true });

        try
        {
            return await Promise.race([
                Promise.resolve().then(() => callback(controller.signal)),
                boundary,
            ]);
        }
        finally
        {
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        }
    }

    /**
     * Calls a Fetch-compatible adapter behind the shared deadline boundary.
     *
     * The fetch receives the request options with the bounded signal in place
     * of the caller's. The caller's signal is `limits.signal`, else
     * `options.signal`.
     *
     * @param {typeof fetch} fetchImplementation Fetch-compatible function.
     * @param {string|URL} url Request URL.
     * @param {object} [options={}] Fetch request options.
     * @param {object} [limits={}] Deadline and cancellation, as `run` takes
     *   them.
     * @param {number} limits.timeoutMs Deadline in milliseconds.
     * @param {AbortSignal} [limits.signal] Caller cancellation.
     * @param {string} [limits.label="Remote request"] Name used in error
     *   messages.
     * @returns {Promise<Response>} The response, not yet read or status-checked.
     * @throws {TypeError} When `fetchImplementation` is not a function.
     * @throws {CjsToolBoundedFetchError} When the request is cancelled, times
     *   out, or the fetch returns no object (`invalid_response`).
     */
    static request(fetchImplementation, url, options = {}, limits = {})
    {
        if (typeof fetchImplementation !== "function")
        {
            throw new TypeError("Bounded fetch requires a Fetch-compatible function");
        }

        const signal = limits.signal ?? options.signal;

        return CjsToolBoundedFetch.run(async boundedSignal =>
        {
            const response = await fetchImplementation(url, {
                ...options,
                signal: boundedSignal,
            });

            if (!response || typeof response !== "object")
            {
                throw new CjsToolBoundedFetchError(
                    "invalid_response",
                    `${limits.label ?? "Remote request"} returned an invalid response`,
                );
            }

            return response;
        }, { ...limits, signal });
    }

    /**
     * Reads one response body incrementally and fails before retaining excess bytes.
     *
     * With `timeoutMs` the read runs behind its own deadline through `run`.
     *
     * @param {Response|object} response Fetch response, or an object with a
     *   Web stream, async-iterable or `arrayBuffer()` body.
     * @param {object} [options={}] Read limits.
     * @param {number} options.maxBytes Largest body accepted; a positive safe
     *   integer.
     * @param {string} [options.label="Remote response"] Name used in error
     *   messages.
     * @param {number} [options.timeoutMs] Deadline for the body read.
     * @param {AbortSignal} [options.signal] Caller cancellation.
     * @returns {Promise<Buffer>} The body bytes.
     * @throws {TypeError} When `maxBytes` is invalid or the signal is not an
     *   AbortSignal.
     * @throws {CjsToolBoundedFetchError} When the read is cancelled, times out,
     *   exceeds `maxBytes`, or the response has no readable body.
     */
    static async readBytes(response, {
        maxBytes,
        label = "Remote response",
        timeoutMs = undefined,
        signal = undefined,
    } = {})
    {
        const maximum = CjsToolBoundedFetch.normalizeLimit(maxBytes, "maxBytes");

        if (timeoutMs !== undefined)
        {
            return CjsToolBoundedFetch.run(
                boundedSignal => CjsToolBoundedFetch.readBytesBody(
                    response,
                    maximum,
                    label,
                    boundedSignal,
                ),
                {
                    timeoutMs,
                    signal,
                    label: `${label} body`,
                },
            );
        }

        if (signal !== undefined && !(signal instanceof AbortSignal))
        {
            throw new TypeError("Bounded response signal must be an AbortSignal");
        }

        return CjsToolBoundedFetch.readBytesBody(response, maximum, label, signal);
    }

    /**
     * Selects a supported response-body reader and enforces cancellation and
     * byte limits.
     *
     * A declared content length over the maximum fails before any read. The
     * body is read as a Web stream, then as an async iterable, then through
     * `arrayBuffer()`, whichever the response offers first.
     *
     * @param {Response|object} response Response to read.
     * @param {number} maximum Largest body accepted.
     * @param {string} label Name used in error messages.
     * @param {AbortSignal} [signal] Cancellation.
     * @returns {Promise<Buffer>} The body bytes.
     * @throws {CjsToolBoundedFetchError} When the read is cancelled, the body
     *   exceeds the maximum, the content length is invalid, or there is no
     *   readable body.
     */
    static async readBytesBody(response, maximum, label, signal)
    {
        CjsToolBoundedFetch.requireActive(signal, `${label} body`);
        const contentLength = CjsToolBoundedFetch.contentLength(response);

        if (contentLength !== null && contentLength > maximum)
        {
            throw CjsToolBoundedFetch.responseTooLarge(label, maximum);
        }

        if (typeof response?.body?.getReader === "function")
        {
            return CjsToolBoundedFetch.readWebStream(response.body, maximum, label, signal);
        }

        if (response?.body?.[Symbol.asyncIterator])
        {
            return CjsToolBoundedFetch.readAsyncIterable(response.body, maximum, label, signal);
        }

        if (typeof response?.arrayBuffer === "function")
        {
            const bytes = Buffer.from(await response.arrayBuffer());

            CjsToolBoundedFetch.requireActive(signal, `${label} body`);
            CjsToolBoundedFetch.requireByteLength(bytes.byteLength, maximum, label);

            return bytes;
        }

        throw new CjsToolBoundedFetchError(
            "invalid_response",
            `${label} does not provide a readable body`,
        );
    }

    /**
     * Reads and parses bounded UTF-8 JSON, retaining compatibility with simple test adapters.
     *
     * A response with a body or `arrayBuffer()` is read through `readBytes`
     * and parsed; one with only `json()` is parsed by it and then measured
     * against `maxBytes`.
     *
     * @param {Response|object} response Fetch response, or an object with a
     *   readable body or a `json()` method.
     * @param {object} [options={}] Read limits.
     * @param {number} options.maxBytes Largest body accepted; a positive safe
     *   integer.
     * @param {string} [options.label="Remote JSON response"] Name used in error
     *   messages.
     * @param {number} [options.timeoutMs] Deadline for the body read.
     * @param {AbortSignal} [options.signal] Caller cancellation.
     * @returns {Promise<JsonValue>} The parsed JSON value.
     * @throws {TypeError} When `maxBytes` is invalid.
     * @throws {CjsToolBoundedFetchError} When the read is cancelled, times out
     *   or is too large, the body is not valid JSON, or there is no readable
     *   body.
     */
    static async readJson(response, {
        maxBytes,
        label = "Remote JSON response",
        timeoutMs = undefined,
        signal = undefined,
    } = {})
    {
        if (timeoutMs !== undefined)
        {
            return CjsToolBoundedFetch.run(
                boundedSignal => CjsToolBoundedFetch.readJson(response, {
                    maxBytes,
                    label,
                    signal: boundedSignal,
                }),
                {
                    timeoutMs,
                    signal,
                    label: `${label} body`,
                },
            );
        }

        if (response?.body || typeof response?.arrayBuffer === "function")
        {
            const bytes = await CjsToolBoundedFetch.readBytes(response, {
                maxBytes,
                label,
                timeoutMs,
                signal,
            });

            try
            {
                return JSON.parse(bytes.toString("utf8"));
            }
            catch (error)
            {
                throw new CjsToolBoundedFetchError(
                    "invalid_response",
                    `${label} is not valid JSON`,
                    { cause: error },
                );
            }
        }

        if (typeof response?.json === "function")
        {
            CjsToolBoundedFetch.requireActive(signal, `${label} body`);
            const value = await response.json();
            let bytes;

            CjsToolBoundedFetch.requireActive(signal, `${label} body`);

            try
            {
                bytes = Buffer.byteLength(JSON.stringify(value));
            }
            catch (error)
            {
                throw new CjsToolBoundedFetchError(
                    "invalid_response",
                    `${label} is not JSON-compatible`,
                    { cause: error },
                );
            }

            CjsToolBoundedFetch.requireByteLength(
                Math.max(bytes, CjsToolBoundedFetch.contentLength(response) ?? 0),
                CjsToolBoundedFetch.normalizeLimit(maxBytes, "maxBytes"),
                label,
            );

            return value;
        }

        throw new CjsToolBoundedFetchError(
            "invalid_response",
            `${label} does not provide a readable body`,
        );
    }

    /**
     * Throws before a timed-out operation can continue into another side effect.
     *
     * @param {AbortSignal} [signal] Signal to check; nothing happens without one.
     * @param {string} [label="Remote request"] Name used in the error message.
     * @throws {Error} The signal's reason when it is an Error, otherwise a
     *   `CjsToolBoundedFetchError` with `request_aborted`, when the signal has
     *   aborted.
     */
    static requireActive(signal, label = "Remote request")
    {
        if (signal?.aborted)
        {
            throw signal.reason instanceof Error
                ? signal.reason
                : new CjsToolBoundedFetchError("request_aborted", `${label} was cancelled`);
        }
    }

    /**
     * Consumes a Web readable stream into a bounded buffer and cancels it on
     * failure.
     *
     * @param {ReadableStream} stream Stream of byte chunks.
     * @param {number} maximum Largest total accepted.
     * @param {string} label Name used in error messages.
     * @param {AbortSignal} [signal] Cancellation; aborting cancels the stream.
     * @returns {Promise<Buffer>} The concatenated bytes.
     * @throws {CjsToolBoundedFetchError} When the read is cancelled, the total
     *   exceeds the maximum, or a chunk is not bytes.
     */
    static async readWebStream(stream, maximum, label, signal)
    {
        const reader = stream.getReader();
        const chunks = [];
        let byteLength = 0;
        const onAbort = () =>
        {
            reader.cancel(signal.reason).catch(() => undefined);
        };

        signal?.addEventListener("abort", onAbort, { once: true });

        try
        {
            while (true)
            {
                CjsToolBoundedFetch.requireActive(signal, `${label} body`);
                const { done, value } = await reader.read();

                if (done)
                {
                    break;
                }

                const chunk = CjsToolBoundedFetch.toBuffer(value, label);

                byteLength += chunk.byteLength;
                CjsToolBoundedFetch.requireByteLength(byteLength, maximum, label);
                chunks.push(chunk);
            }
        }
        catch (error)
        {
            await reader.cancel(error).catch(() => undefined);
            throw error;
        }
        finally
        {
            signal?.removeEventListener("abort", onAbort);
            reader.releaseLock();
        }

        return Buffer.concat(chunks, byteLength);
    }

    /**
     * Consumes a Node-style async byte stream into a bounded buffer with abort
     * propagation.
     *
     * @param {AsyncIterable<Uint8Array|ArrayBuffer>} stream Byte chunks; its
     *   `destroy` method, when present, is called on abort.
     * @param {number} maximum Largest total accepted.
     * @param {string} label Name used in error messages.
     * @param {AbortSignal} [signal] Cancellation.
     * @returns {Promise<Buffer>} The concatenated bytes.
     * @throws {CjsToolBoundedFetchError} When the read is cancelled, the total
     *   exceeds the maximum, or a chunk is not bytes.
     */
    static async readAsyncIterable(stream, maximum, label, signal)
    {
        const chunks = [];
        let byteLength = 0;
        const onAbort = () => stream.destroy?.(signal.reason);

        signal?.addEventListener("abort", onAbort, { once: true });

        try
        {
            for await (const value of stream)
            {
                CjsToolBoundedFetch.requireActive(signal, `${label} body`);
                const chunk = CjsToolBoundedFetch.toBuffer(value, label);

                byteLength += chunk.byteLength;
                CjsToolBoundedFetch.requireByteLength(byteLength, maximum, label);
                chunks.push(chunk);
            }
        }
        finally
        {
            signal?.removeEventListener("abort", onAbort);
        }

        return Buffer.concat(chunks, byteLength);
    }

    /**
     * Parses a non-negative safe content-length header when it describes the
     * decoded body, otherwise reports that no usable length was supplied.
     *
     * Headers are read through `headers.get` or as a plain object. Any
     * content encoding other than `identity` makes the length unusable.
     *
     * @param {Response|object} response Response whose headers to read.
     * @returns {number|null} The decoded body length, or null when absent or
     *   not usable.
     * @throws {CjsToolBoundedFetchError} With `invalid_response` when the
     *   header is not a non-negative safe integer.
     */
    static contentLength(response)
    {
        const encoding = typeof response?.headers?.get === "function"
            ? response.headers.get("content-encoding")
            : response?.headers?.["content-encoding"];

        // Fetch decodes content coding but retains the encoded Content-Length.
        // Small gzip payloads can be larger on the wire than after decoding.
        // Bound those responses by the bytes read, not the transfer header.
        if (encoding && String(encoding).trim().toLowerCase() !== "identity")
        {
            return null;
        }

        const source = typeof response?.headers?.get === "function"
            ? response.headers.get("content-length")
            : response?.headers?.["content-length"];

        if (source === undefined || source === null || source === "")
        {
            return null;
        }

        const value = Number(source);

        if (!Number.isSafeInteger(value) || value < 0)
        {
            throw new CjsToolBoundedFetchError(
                "invalid_response",
                "Remote response has an invalid content length",
            );
        }

        return value;
    }

    /**
     * Rejects an accumulated response size that exceeds the configured maximum.
     *
     * @param {number} byteLength Bytes accumulated so far.
     * @param {number} maximum Largest total accepted.
     * @param {string} label Name used in the error message.
     * @throws {CjsToolBoundedFetchError} With `response_too_large` when
     *   `byteLength` exceeds `maximum`.
     */
    static requireByteLength(byteLength, maximum, label)
    {
        if (byteLength > maximum)
        {
            throw CjsToolBoundedFetch.responseTooLarge(label, maximum);
        }
    }

    /**
     * Constructs the stable coded error used when a remote body exceeds its
     * limit.
     *
     * @param {string} label Name used in the message.
     * @param {number} maximum The limit that was exceeded, in bytes.
     * @returns {CjsToolBoundedFetchError} An error with code
     *   `response_too_large`; not thrown here.
     */
    static responseTooLarge(label, maximum)
    {
        return new CjsToolBoundedFetchError(
            "response_too_large",
            `${label} exceeds its ${maximum}-byte limit`,
        );
    }

    /**
     * Converts byte buffers and typed-array views to a Node buffer without
     * accepting other chunks.
     *
     * A Buffer is returned as is; an ArrayBuffer or view is wrapped without
     * copying.
     *
     * @param {Buffer|ArrayBuffer|ArrayBufferView} value Body chunk.
     * @param {string} label Name used in the error message.
     * @returns {Buffer} The chunk as a Buffer.
     * @throws {CjsToolBoundedFetchError} With `invalid_response` when the chunk
     *   is not bytes.
     */
    static toBuffer(value, label)
    {
        if (Buffer.isBuffer(value))
        {
            return value;
        }

        if (value instanceof ArrayBuffer)
        {
            return Buffer.from(value);
        }

        if (ArrayBuffer.isView(value))
        {
            return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        }

        throw new CjsToolBoundedFetchError(
            "invalid_response",
            `${label} returned a non-byte body chunk`,
        );
    }

    /**
     * Validates a configured bound as a positive safe integer.
     *
     * @param {number} value Bound to check.
     * @param {string} label Option name used in the error message.
     * @returns {number} The value, unchanged.
     * @throws {TypeError} When the value is not a safe integer of at least 1.
     */
    static normalizeLimit(value, label)
    {
        if (!Number.isSafeInteger(value) || value < 1)
        {
            throw new TypeError(`Bounded fetch ${label} must be a positive integer`);
        }

        return value;
    }

}
