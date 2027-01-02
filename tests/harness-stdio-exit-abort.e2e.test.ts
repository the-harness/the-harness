import { once } from "node:events";
import http2 from "node:http2";
import { Duplex, PassThrough, Writable } from "node:stream";
import { effectScope } from "reactivity";
import { expect, it } from "vite-plus/test";
import { RootServerTransport } from "../packages/transport/src/index.ts";
import { StdioTransportClient } from "../packages/transport-stdio/src/client.ts";
import { attachHttp2Shims, createStdioDuplex, isDuplexClosed } from "../packages/transport-stdio/src/duplex.ts";
import { attachHttp2Server, createHttp2Client } from "../packages/transport-stdio/src/http2.ts";

it("aborts active HTTP/2 stream and call synchronously during retire on child exit without crashing", async () => {
  // Plain JS worker avoids Node v26 strip-only failure on unrelated workspace TS parameter properties.
  const childScript = `
    import http2 from "node:http2";
    import { Duplex } from "node:stream";
    const duplex = Duplex.from({ readable: process.stdin, writable: process.stdout });
    duplex.setTimeout = () => duplex;
    duplex.setNoDelay = () => duplex;
    duplex.setKeepAlive = () => duplex;
    duplex.ref = () => duplex;
    duplex.unref = () => duplex;
    const server = http2.createServer();
    server.on("stream", (stream, headers) => {
      stream.on("error", () => {});
      const rawMeta = headers["x-harness-meta"];
      const meta = typeof rawMeta === "string" ? JSON.parse(decodeURIComponent(rawMeta)) : {};
      if (headers[":path"] === "/stream") {
        stream.respond({ ":status": 200, "content-type": "application/x-ndjson" });
        stream.write(JSON.stringify({ type: "stream:data", data: "ready" }) + "\\n");
        return;
      }
      if (meta.route === "hang") {
        return;
      }
      if (meta.route === "exit") {
        stream.respond({ ":status": 200, "content-type": "application/json" });
        stream.end(JSON.stringify({ ok: true, result: "exiting" }));
        setTimeout(() => process.exit(1), 10);
        return;
      }
      stream.respond({ ":status": 404 });
      stream.end();
    });
    server.emit("connection", duplex);
  `;

  const client = new StdioTransportClient({
    command: process.execPath,
    args: ["--input-type=module", "-e", childScript],
  });
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on("uncaughtException", onUncaught);

  const streamAbort = new AbortController();
  const callAbort = new AbortController();
  let disconnected = false;
  client.onDisconnect(() => {
    disconnected = true;
    streamAbort.abort(new Error("scope disposed on disconnect"));
    callAbort.abort(new Error("scope disposed on disconnect"));
  });

  try {
    await client.connect();
    const iter = client.stream("/watch", { signal: streamAbort.signal })[Symbol.asyncIterator]();
    await expect(iter.next()).resolves.toEqual({ value: "ready", done: false });
    const pendingCall = client.call("hang", { signal: callAbort.signal });
    await expect(client.call("exit")).resolves.toBe("exiting");

    const [nextChunk] = await Promise.all([
      iter.next(),
      pendingCall.catch((error: unknown) => error),
    ]);
    expect(disconnected).toBe(true);
    expect(nextChunk.done).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(uncaught).toEqual([]);
  } finally {
    process.off("uncaughtException", onUncaught);
    client.dispose();
  }
});

it("does not trigger JSStreamSocket assertion when duplex ends and is destroyed while streams abort", async () => {
  const cIn = new PassThrough();
  const sDuplex = attachHttp2Shims(
    new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        cIn.write(chunk, cb);
      },
      final(cb) {
        cIn.end(cb);
      },
    }),
  );
  const cOut = new Writable({
    write(chunk, _enc, cb) {
      sDuplex.push(chunk);
      setTimeout(cb, 15);
    },
    final(cb) {
      setTimeout(() => {
        sDuplex.push(null);
        cb();
      }, 15);
    },
  });
  const cDuplex = createStdioDuplex(cIn, cOut);

  const transport = new RootServerTransport();
  const scope = effectScope(true);
  scope.run(() => {
    transport.useStream("/s1", async function* (_body, signal) {
      yield "ready";
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    });
    transport.useStream("/s2", async function* (_body, signal) {
      yield "ready";
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    });
  });
  const stopServer = attachHttp2Server(transport, sDuplex);
  const session = http2.connect("http://localhost", { createConnection: () => cDuplex });
  session.on("error", () => {});

  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on("uncaughtException", onUncaught);

  try {
    await once(session, "remoteSettings");
    const http2Client = createHttp2Client(
      () => session,
      () => false,
      () => isDuplexClosed(cDuplex),
    );
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const s1 = http2Client.handleStream("/s1", { signal: ac1.signal })[Symbol.asyncIterator]();
    const s2 = http2Client.handleStream("/s2", { signal: ac2.signal })[Symbol.asyncIterator]();
    await expect(s1.next()).resolves.toEqual({ value: "ready", done: false });
    await expect(s2.next()).resolves.toEqual({ value: "ready", done: false });
    const p1 = s1.next().catch(() => ({ done: true, value: undefined }));
    const p2 = s2.next().catch(() => ({ done: true, value: undefined }));

    cDuplex.once("end", () => {
      cDuplex.destroy();
      ac1.abort();
      ac2.abort();
    });
    setTimeout(() => cIn.push(null), 50);

    await Promise.all([p1, p2]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(uncaught).toEqual([]);
  } finally {
    process.off("uncaughtException", onUncaught);
    stopServer();
    scope.stop();
    session.destroy();
    cDuplex.destroy();
  }
});

it("handles repeated error events on ClientHttp2Stream without crashing", async () => {
  const cIn = new PassThrough();
  const cOut = new PassThrough();
  const sDuplex = createStdioDuplex(cOut, cIn);
  const cDuplex = createStdioDuplex(cIn, cOut);
  const server = http2.createServer();
  server.on("error", () => {});
  server.on("sessionError", () => {});
  server.on("stream", (stream) => {
    stream.on("error", () => {});
    (stream as http2.ServerHttp2Stream).respond({ ":status": 200 });
  });
  server.emit("connection", sDuplex);

  const session = http2.connect("http://localhost", { createConnection: () => cDuplex });
  session.on("error", () => {});
  const originalRequest = session.request.bind(session);
  let captured: http2.ClientHttp2Stream | undefined;
  session.request = ((...args: Parameters<typeof session.request>) => {
    captured = originalRequest(...args);
    return captured;
  }) as typeof session.request;

  try {
    await once(session, "remoteSettings");
    const http2Client = createHttp2Client(
      () => session,
      () => false,
    );
    const call = http2Client.handleCall("echo");
    expect(captured).toBeDefined();
    captured!.emit("error", new Error("first error"));
    captured!.emit("error", new Error("second error"));
    await expect(call).rejects.toThrow("first error");
  } finally {
    server.close();
    sDuplex.destroy();
    cDuplex.destroy();
  }
});
