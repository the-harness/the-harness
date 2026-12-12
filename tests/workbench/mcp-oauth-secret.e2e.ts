import { mkdirSync } from "node:fs";
import type { SaveMcpServer } from "../../packages/mcp/src/contract.ts";
import { expect, test } from "./fixtures.ts";

const evidence = process.env.MCP_EVIDENCE;
async function capture(page: import("@playwright/test").Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}

test("MCP saved OAuth client secret can be cleared", async ({ page }) => {
  let saved: SaveMcpServer | undefined;
  const item = {
    id: "oauth-fixture", name: "OAuth fixture", revision: "1", source: "configured", readonly: false,
    transport: "http", enabled: true, status: "disconnected", tools: [], resourcesCount: 0, promptsCount: 0,
    url: "https://mcp.example.test", authMode: "oauth", oauth: { clientId: "fixture", hasClientSecret: true },
  };
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      const reply = (value: unknown) => socket.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result: JSON.stringify(value) }));
      if (frame.type === "request" && frame.path.endsWith("/rpc/mcp.list")) reply([item]);
      else if (frame.type === "request" && frame.path.endsWith("/rpc/mcp.save")) { saved = JSON.parse(frame.body); reply(item); }
      else server.send(raw);
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByText("MCP: Manage Servers", { exact: true }).click();
  const panel = page.getByRole("region", { name: "MCP servers" });
  await panel.getByRole("button", { name: "Edit server", exact: true }).click();
  await capture(page, "mcp-oauth-secret");
  await panel.getByRole("button", { name: "Clear saved secret", exact: true }).click();
  await expect(panel.getByPlaceholder("Secret will be cleared", { exact: true })).toBeDisabled();
  await panel.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect.poll(() => saved?.oauth?.clearClientSecret).toBe(true);
});
