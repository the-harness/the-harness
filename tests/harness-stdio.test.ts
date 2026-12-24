import { afterEach, describe, expect, test } from "vite-plus/test";
import { createHarnessRegistry } from "../packages/gateway/src/index.ts";
import { StdioHarnessService } from "../packages/harness-stdio/src/index.ts";
import type { TransportClient } from "../packages/transport/src/index.ts";

describe("harness-stdio end-to-end", () => {
  const disposables: Array<() => void> = [];

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.();
    }
  });

  function createService(): StdioHarnessService {
    const server = new URL("../packages/harness-stdio/src/index.ts", import.meta.url).href;
    const diPkg = new URL("../packages/di/src/index.ts", import.meta.url).href;
    const transportPkg = new URL("../packages/transport/src/index.ts", import.meta.url).href;
    const childScript = `
      import { Scope } from ${JSON.stringify(diPkg)};
      import { serveStdioRuntime } from ${JSON.stringify(server)};
      import { ServerTransport } from ${JSON.stringify(transportPkg)};
      const rootScope = Scope.createRoot();
      rootScope.provide(ServerTransport);
      const root = rootScope.get(ServerTransport);
      const register = (target, s) => {
        target.useCall("ping", async (body) =>
          JSON.stringify({
            echo: body ? JSON.parse(body) : null,
            scope: s,
            path: "/rpc/ping",
          }),
        );
        target.useStream("/events", async function* () {
          yield "chunk-1";
          yield "chunk-2";
        });
      };
      rootScope.setup(() => register(root, []));
      const child = rootScope.createChild();
      child.provide(ServerTransport, root.childScope("s1"));
      child.setup(() => register(child.get(ServerTransport), ["s1"]));
      serveStdioRuntime(root);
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

    const runtime = (await registry.resolve("stdio-worker")) as TransportClient;
    const { signal } = new AbortController();
    const rpcResult = await runtime.call("ping", {
      scope: ["s1"],
      body: JSON.stringify({ hello: "world" }),
      signal,
    });
    expect(JSON.parse(rpcResult as string)).toEqual({
      echo: { hello: "world" },
      scope: ["s1"],
      path: "/rpc/ping",
    });

    const chunks: unknown[] = [];
    for await (const chunk of runtime.stream("/events", { scope: ["s1"], signal })) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual(["chunk-1", "chunk-2"]);
  });

  test("retires a resolved stdio runtime when its harness is unregistered", async () => {
    const service = createService();
    const registry = createHarnessRegistry();
    registry.register(service.toRegistration());
    const runtime = (await registry.resolve("stdio-worker")) as TransportClient;
    const { signal } = new AbortController();

    const ping = () => runtime.call("ping", { signal });
    await expect(ping()).resolves.toBe(JSON.stringify({ echo: null, scope: [], path: "/rpc/ping" }));

    await registry.unregister("stdio-worker");

    const events = runtime.stream("/events", { signal });
    await Promise.all([
      expect(service.resolveRuntime()).rejects.toThrow("Stdio transport disposed"),
      expect(ping()).rejects.toThrow("Stdio transport disposed"),
      expect(events[Symbol.asyncIterator]().next()).rejects.toThrow("Stdio transport disposed"),
    ]);
  });
});
