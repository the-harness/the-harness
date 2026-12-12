import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js";
import { StreamableHTTPServerTransport } from "../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.js";
import { expect, test as base, type Page } from "./fixtures.ts";
import { screenshot as capture } from "./integration-settings.fixture.ts";

const test = base.extend<{}, { secretStorageKey: void }>({
  secretStorageKey: [async ({}, use) => {
    const directory = mkdtempSync(join(import.meta.dirname, "../../temp/artifacts/mcp-retention-key-"));
    const keyFile = join(directory, "key");
    writeFileSync(keyFile, randomBytes(32));
    const previous = process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
    process.env.HARNESS_SECRET_STORAGE_KEY_FILE = keyFile;
    try {
      await use();
    } finally {
      if (previous === undefined) delete process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
      else process.env.HARNESS_SECRET_STORAGE_KEY_FILE = previous;
      rmSync(directory, { recursive: true, force: true });
    }
  }, { scope: "worker", auto: true }],
});

async function configurePage(page: Page, alterTest: (input: Record<string, unknown>) => void) {
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "stream:open" && frame.path === "/stream/state-sync:gateway.catalog") {
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data: JSON.stringify({ type: "snapshot", snapshot: { value: { defaultHarnessId: "local-default", items: [{ harnessId: "local-default", name: "Local fixture", kind: "local", status: "connected" }] } } }) }));
      } else if (frame.type === "request" && frame.path.endsWith("/rpc/mcp.test")) {
        const input = JSON.parse(frame.body);
        alterTest(input);
        frame.body = JSON.stringify(input);
        server.send(JSON.stringify(frame));
      } else server.send(raw);
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByText("MCP: Manage Servers", { exact: true }).click();
  return page.getByRole("region", { name: "MCP servers" });
}

for (const transport of ["stdio", "http"] as const) {
  test(`MCP preserves saved ${transport === "stdio" ? "environment variables" : "HTTP headers"} while editing unrelated fields`, async ({ page }) => {
    const directory = mkdtempSync(join(import.meta.dirname, "../../temp/artifacts/mcp-retention-data-"));
    const report = join(directory, "received.json");
    const keys = transport === "stdio"
      ? ["SYNTHETIC_KEEP", "SYNTHETIC_REPLACE", "SYNTHETIC_CLEAR", "SYNTHETIC_DELETE"]
      : ["X-Synthetic-Keep", "X-Synthetic-Replace", "X-Synthetic-Clear", "X-Synthetic-Delete"];
    const received: (string | null)[][] = [];
    const endpoint = createServer(async (req, res) => {
      received.push(keys.map((key) => req.headers[key.toLowerCase()] as string ?? null));
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      const server = new McpServer({ name: "saved-header-fixture", version: "1" });
      const connection = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(connection);
      await connection.handleRequest(req, res, body);
    });
    if (transport === "http") await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    try {
      let testMode: "valid" | "stale-revision" | "other-server" = "valid";
      const panel = await configurePage(page, (input) => {
        if (testMode === "stale-revision") input.revision = "stale";
        if (testMode === "other-server") input.existingId = "different-server";
      });
      await panel.getByRole("button", { name: "Add Server", exact: true }).click();
      await panel.getByRole("textbox", { name: "Name", exact: true }).fill(`Saved ${transport} values`);
      await panel.getByRole("switch", { name: "Enabled", exact: true }).uncheck();
      if (transport === "stdio") {
        const script = join(directory, "server.cjs");
        writeFileSync(script, `const fs = require('node:fs'); const readline = require('node:readline');
const keys = ${JSON.stringify(keys)};
readline.createInterface({ input: process.stdin }).on('line', line => {
 const message = JSON.parse(line);
 if (message.id === undefined) return;
 if (message.method === 'initialize') fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify(keys.map(key => process.env[key] ?? null)));
 const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: {}, serverInfo: { name: 'saved-env-fixture', version: '1' } } : message.method === 'tools/list' ? { tools: [] } : {};
 process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
});`);
        await panel.getByRole("textbox", { name: "Command", exact: true }).fill(process.execPath);
        await panel.getByRole("textbox", { name: "Arguments", exact: true }).fill(JSON.stringify([script]));
      } else {
        await panel.getByRole("radio", { name: "HTTP", exact: true }).click();
        const address = endpoint.address();
        if (!address || typeof address === "string") throw new Error("HTTP fixture did not start");
        await panel.getByLabel("Server URL", { exact: true }).fill(`http://127.0.0.1:${address.port}/mcp`);
      }
      const addLabel = transport === "stdio" ? "Add variable" : "Add header";
      const keyPlaceholder = transport === "stdio" ? "KEY" : "Header-Name";
      for (const [index, key] of keys.entries()) {
        await panel.getByRole("button", { name: addLabel, exact: true }).click();
        await panel.getByPlaceholder(keyPlaceholder, { exact: true }).nth(index).fill(key);
        await panel.getByPlaceholder("value", { exact: true }).nth(index).fill(`synthetic-original-${index}`);
      }
      await panel.getByRole("button", { name: "Add Server", exact: true }).click();
      await panel.getByRole("listitem").filter({ hasText: `${transport} values` }).getByRole("button", { name: "Edit server", exact: true }).click();
      await panel.getByRole("textbox", { name: "Name", exact: true }).fill(`Renamed ${transport} values`);
      await panel.getByRole("button", { name: "Save Changes", exact: true }).click();
      await panel.getByRole("listitem").filter({ hasText: `${transport} values` }).getByRole("button", { name: "Edit server", exact: true }).click();
      await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
      await expect(panel.getByText(/Connected in \d+ms/)).toBeVisible();
      await capture(page, `mcp-preserve-${transport}`);
      const values = () => transport === "stdio" ? JSON.parse(readFileSync(report, "utf8")) : received.at(-1);
      expect(values()).toEqual(keys.map((_, index) => `synthetic-original-${index}`));
      for (const mode of ["stale-revision", "other-server"] as const) {
        testMode = mode;
        await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
        await expect(panel.getByRole("alert")).toContainText("same configured server and revision");
      }
      testMode = "valid";
      if (transport === "http") {
        const url = panel.getByLabel("Server URL", { exact: true });
        const original = await url.inputValue();
        await url.fill(original.replace("127.0.0.1", "localhost"));
        const before = received.length;
        await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
        await expect(panel.getByRole("alert")).toContainText("different origin");
        await panel.getByRole("button", { name: "Save Changes", exact: true }).click();
        await expect(panel.getByRole("alert")).toContainText("different origin");
        expect(received).toHaveLength(before);
        await url.fill(original);
      }
      await panel.getByRole("tab", { name: "JSON", exact: true }).click();
      const json = panel.getByRole("textbox", { name: "MCP JSON configuration", exact: true });
      expect(await json.inputValue()).not.toContain("synthetic-original");
      const snippet = JSON.parse(await json.inputValue());
      const entry = Object.values(snippet.mcpServers)[0] as Record<string, unknown>;
      entry[transport === "stdio" ? "env" : "headers"] = { [keys[1]!]: "synthetic-replacement" };
      await json.fill(JSON.stringify(snippet));
      await panel.getByRole("tab", { name: "Form", exact: true }).click();
      const saved = panel.getByPlaceholder("Saved · enter replacement", { exact: true });
      await expect(saved).toHaveCount(3);
      await expect(panel.getByPlaceholder("value", { exact: true })).toHaveValue("synthetic-replacement");
      await panel.getByRole("button", { name: "Clear saved value", exact: true }).nth(1).click();
      await panel.getByRole("button", { name: transport === "stdio" ? "Remove variable" : "Remove header", exact: true }).nth(3).click();
      await panel.getByRole("button", { name: "Save Changes", exact: true }).click();
      await panel.getByRole("listitem").filter({ hasText: `${transport} values` }).getByRole("button", { name: "Edit server", exact: true }).click();
      await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
      await expect(panel.getByText(/Connected in \d+ms/)).toBeVisible();
      expect(values()).toEqual(["synthetic-original-0", "synthetic-replacement", "", null]);
    } finally {
      endpoint.closeAllConnections();
      if (endpoint.listening) await new Promise<void>((resolve) => endpoint.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
