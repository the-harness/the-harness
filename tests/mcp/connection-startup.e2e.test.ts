import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it.each(["join", "call tools", "cancel tool calls", "unregister", "dispose"] as const)(
  "owns an in-flight MCP handshake when callers %s",
  async (action) => {
    const modules = await createHarnessModules();
    const firstHandshake = Promise.withResolvers<void>();
    const releaseHandshake = Promise.withResolvers<void>();
    const initialList = Promise.withResolvers<void>();
    const releaseInitialList = Promise.withResolvers<void>();
    const serverName = "startup-fixture";
    let handshakes = 0;
    let firstClosed = false;
    let toolCalls = 0;
    const http = createServer(async (request, response) => {
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      request.setEncoding("utf8");
      let body = "";
      for await (const chunk of request) body += chunk;
      const message = JSON.parse(body) as {
        id?: number;
        method: string;
        params?: { protocolVersion: string };
      };

      let result: unknown;
      if (message.method === "initialize") {
        handshakes++;
        if (handshakes === 1) {
          response.once("close", () => {
            firstClosed = true;
          });
          firstHandshake.resolve();
          await releaseHandshake.promise;
        }
        result = {
          protocolVersion: message.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version: "1.0.0" },
        };
      } else if (message.method === "tools/list") {
        if (action === "call tools" && handshakes === 1) {
          initialList.resolve();
          await releaseInitialList.promise;
        }
        result = { tools: [{ name: "echo", inputSchema: { type: "object" } }] };
      } else if (message.method === "tools/call") {
        toolCalls++;
        result = { content: [{ type: "text", text: "echo" }] };
      } else {
        response.writeHead(202).end();
        return;
      }
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const [di, mcp] = await Promise.all([
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/mcp/src/index.ts")>("/packages/mcp/src/index.ts"),
      ]);
      const root = di.Scope.createRoot();
      root.provide(mcp.McpService);
      const service = root.get(mcp.McpService);
      try {
        const config = {
          id: serverName,
          label: serverName,
          transport: "http" as const,
          url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
          startupTimeoutMs: 2_000,
        };
        const unregister = service.registerServer(config);
        await firstHandshake.promise;
        const connecting = service.connect(serverName);
        void connecting.catch(() => {});
        if (action === "join" || action === "call tools" || action === "cancel tool calls") {
          const listing = service.listTools(serverName);
          void listing.catch(() => {});
          const calling = action !== "join" ? service.callTool(serverName, "echo") : undefined;
          void calling?.catch(() => {});
          if (action === "cancel tool calls") {
            const alreadyCanceled = new AbortController();
            const waiting = new AbortController();
            const before = new Error("canceled before waiting");
            const during = new Error("canceled while waiting");
            alreadyCanceled.abort(before);
            let canceled: PromiseSettledResult<unknown>[] | undefined;
            void Promise.allSettled([
              service.callTool(serverName, "echo", {}, alreadyCanceled.signal),
              service.callTool(serverName, "echo", {}, waiting.signal),
            ]).then((results) => {
              canceled = results;
            });
            waiting.abort(during);
            await expect.poll(() => canceled, { timeout: 1_000 }).toEqual([
              { status: "rejected", reason: before },
              { status: "rejected", reason: during },
            ]);
            expect(service.getStatus(serverName)).toBe("connecting");
            expect(toolCalls).toBe(0);
          }
          releaseHandshake.resolve();
          if (calling) {
            if (action === "call tools") await initialList.promise;
            await expect.poll(() => toolCalls, { timeout: 1_000 }).toBe(1);
            await expect(calling).resolves.toEqual({ content: [{ type: "text", text: "echo" }] });
            if (action === "call tools") {
              expect(service.tools.value).toEqual([]);
              releaseInitialList.resolve();
            }
          }
          const [, tools] = await Promise.all([connecting, listing]);
          expect(tools).toMatchObject([{ rawName: "echo" }]);
          expect(service.getStatus(serverName)).toBe("connected");
          await service.disconnect(serverName);
        } else {
          if (action === "unregister") unregister();
          else root.dispose();
          await expect.poll(() => firstClosed, { timeout: 1_000 }).toBe(true);
          await expect(connecting).rejects.toMatchObject({ name: "AbortError" });
          expect(service.getStatus(serverName)).toBe("disconnected");
          expect(service.tools.value).toEqual([]);
        }
        expect(handshakes).toBe(1);

        if (action !== "dispose") {
          if (action === "unregister") service.registerServer(config);
          await service.connect(serverName);
          expect(handshakes).toBe(2);
          expect(service.tools.value).toMatchObject([{ rawName: "echo" }]);
        }
      } finally {
        releaseHandshake.resolve();
        releaseInitialList.resolve();
        await service.dispose();
        root.dispose();
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        http.close((error) => (error ? reject(error) : resolve()));
        http.closeAllConnections();
      });
      await modules.close();
    }
  },
);
