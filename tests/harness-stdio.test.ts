import { afterEach, describe, expect, test } from "vite-plus/test";
import { createHarnessRegistry } from "../packages/gateway/src/index.ts";
import { StdioHarnessService } from "../packages/harness-stdio/src/index.ts";

describe("harness-stdio end-to-end", () => {
  const disposables: Array<() => void> = [];

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.();
    }
  });

  function createService(): StdioHarnessService {
    const server = new URL("../packages/harness-stdio/src/server.ts", import.meta.url).href;
    const childScript = `
      import { serveStdioRuntime } from ${JSON.stringify(server)};
      serveStdioRuntime({
        async handleCall(scope, route, body) {
          return JSON.stringify({
            echo: body ? JSON.parse(body) : null,
            scope,
            path: "/rpc/" + route,
          });
        },
        async *handleStream() {
          yield "chunk-1";
          yield "chunk-2";
        },
      });
    `;

    const service = new StdioHarnessService({
      meta: { harnessId: "stdio-worker", name: "Stdio Worker", kind: "worker" },
      command: process.execPath,
      args: ["--input-type=module", "-e", childScript],
    });
    disposables.push(() => service.dispose());
    return service;
  }

  test("routes RPC calls and streams across a spawned stdio child process", async () => {
    const service = createService();
    const registry = createHarnessRegistry();
    registry.register(service.toRegistration());

    const runtime = await registry.resolve("stdio-worker");
    const { signal } = new AbortController();
    const rpcResult = await runtime.handleCall(
      ["s1"],
      "ping",
      JSON.stringify({ hello: "world" }),
      signal,
    );
    expect(JSON.parse(rpcResult as string)).toEqual({
      echo: { hello: "world" },
      scope: ["s1"],
      path: "/rpc/ping",
    });

    const chunks: unknown[] = [];
    for await (const chunk of runtime.handleStream(["s1"], "/events", undefined, signal)) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual(["chunk-1", "chunk-2"]);
  });

  test("retires a resolved stdio runtime when its harness is unregistered", async () => {
    const service = createService();
    const registry = createHarnessRegistry();
    registry.register(service.toRegistration());
    const runtime = await registry.resolve("stdio-worker");
    const { signal } = new AbortController();

    const ping = () => runtime.handleCall([], "ping", undefined, signal);
    await expect(ping()).resolves.toBe(JSON.stringify({ echo: null, scope: [], path: "/rpc/ping" }));

    await registry.unregister("stdio-worker");

    const events = runtime.handleStream([], "/events", undefined, signal);
    await Promise.all([
      expect(service.resolveRuntime()).rejects.toThrow("Stdio harness disposed"),
      expect(ping()).rejects.toThrow("Stdio harness disposed"),
      expect(events[Symbol.asyncIterator]().next()).rejects.toThrow("Stdio harness disposed"),
    ]);
  });
});
