import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";

it("paginates MCP tools/list across cursors in refreshTools and probe, retaining last complete snapshot on failure", async () => {
  const modules = await createHarnessModules();
  let failPage2 = false;
  const { url } = await createHttpFixtureServer(async (request, response) => {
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
      params?: { protocolVersion?: string; cursor?: string };
    };

    if (message.method === "initialize") {
      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "paginated-fixture", version: "1.0.0" },
          },
        }),
      );
      return;
    }

    if (message.method === "tools/list") {
      const cursor = message.params?.cursor;
      if (!cursor) {
        response.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              tools: [{ name: "first", inputSchema: { type: "object" } }],
              nextCursor: "page-2",
            },
          }),
        );
        return;
      }
      if (cursor === "page-2") {
        if (failPage2) {
          response.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32000, message: "page 2 failed" },
            }),
          );
          return;
        }
        response.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              tools: [{ name: "second", inputSchema: { type: "object" } }],
            },
          }),
        );
        return;
      }
    }

    response.writeHead(202).end();
  });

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
        id: "paginated",
        label: "Paginated",
        transport: "http" as const,
        url: `${url}/mcp`,
        startupTimeoutMs: 2_000,
      };

      const probe = await service.testConnection({
        id: "paginated",
        name: "Paginated",
        transport: "http",
        url: config.url,
        startupTimeoutMs: 2_000,
      });
      expect(probe.ok).toBe(true);
      expect(probe.toolCount).toBe(2);

      service.registerServer(config);
      const tools = await service.listTools("paginated");
      expect(tools.map((t) => t.rawName)).toEqual(["first", "second"]);

      failPage2 = true;
      await expect(service.refreshTools("paginated")).rejects.toThrow(/page 2 failed/);
      expect(service.tools.value.map((t) => t.rawName)).toEqual(["first", "second"]);
    } finally {
      await service.dispose();
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
