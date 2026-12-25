import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

// The proxy's server in its own process, so its event loop can be blocked while this one sends: a message makes it
// spin for that many milliseconds, as a large synchronous answer does.
const SERVER = `
import { CjsToolHttpProxy } from ${JSON.stringify(new URL("../src/proxy/index.js", import.meta.url).href)};
const server = new CjsToolHttpProxy({ sde: { async OpenTarget() { return null; } } }).CreateServer();
server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));
process.on("message", message =>
{
    const until = performance.now() + message.block;
    while (performance.now() < until) { /* a large synchronous answer */ }
});
`;

test("a request that arrives while the server is blocked past Node's idle timeout is answered, not reset", { timeout: 30000 }, async () =>
{
    const child = spawn(process.execPath, [ "--input-type=module", "-e", SERVER ], { stdio: [ "ignore", "inherit", "inherit", "ipc" ] });
    try
    {
        const { port } = await new Promise(resolve => child.once("message", resolve));
        const url = `http://127.0.0.1:${port}/no-such-route`;

        // The first answer leaves a pooled keep-alive socket.
        const first = await fetch(url);
        await first.arrayBuffer();

        // The server blocks past Node's 5 s idle timeout, and the next request goes out on the pooled socket while it
        // is blocked, well inside the client's own keep-alive window.
        child.send({ block: 6000 });
        await new Promise(resolve => setTimeout(resolve, 500));
        let second;
        try
        {
            second = await fetch(url);
            await second.arrayBuffer();
        }
        catch (error)
        {
            assert.fail(`the pooled socket was reset: ${error.cause ? error.cause.code : error.message}`);
        }

        assert.equal(second.status, 404);
        assert.equal(second.headers.get("keep-alive"), null, "no idle timeout is offered to the client");
    }
    finally
    {
        child.kill();
    }
});
