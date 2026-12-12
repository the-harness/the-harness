import { expect, test, capture, open, intercept } from "./integration-audit.fixture.ts";

test("MCP reports connection action failures visibly", async ({ page }) => {
  const server = { id: "failure", name: "Fixture MCP", source: "configured", readonly: false, transport: "stdio", enabled: true, status: "disconnected", command: "node", tools: [], resourcesCount: 0, promptsCount: 0, revision: "1" };
  await intercept(page, { "rpc:mcp.list": [server], "rpc:mcp.connect": new Error("Connection fixture unavailable") });
  const panel = await open(page);
  await panel.getByRole("button", { name: "Back to MCP servers" }).click();
  await panel.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
  if (process.env.UX_BEFORE) await capture(page, "mcp-connect-error");
  await expect(page.getByText("Connection fixture unavailable", { exact: true })).toBeVisible();
  await expect(page.locator(".ui-notification-toast").filter({ hasText: "Connection fixture unavailable" })).toHaveCSS("opacity", "1");
  if (!process.env.UX_BEFORE) await capture(page, "mcp-connect-error");
});