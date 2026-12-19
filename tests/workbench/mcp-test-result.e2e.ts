import type { WebSocketRoute } from "./fixtures.ts";
import { expect, test, screenshot, openMcp } from "./integration-settings.fixture.ts";

test("MCP clears connection results after editing the tested configuration", async ({ page }) => {
  let calls = 0;
  let pending: { socket: WebSocketRoute; id: string } | undefined;
  const result = JSON.stringify({ ok: true, latencyMs: 5, toolCount: 2, resourceCount: 0, promptCount: 0 });
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "stream:open" && frame.path === "/stream/state-sync:gateway.catalog") {
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data: JSON.stringify({ type: "snapshot", snapshot: { value: { defaultHarnessId: "local-default", items: [{ harnessId: "local-default", name: "Local fixture", kind: "local", status: "connected" }] } } }) }));
      } else if (frame.type === "request" && frame.path.endsWith("/rpc/mcp.test")) {
        if (calls++ === 0) socket.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result }));
        else pending = { socket, id: frame.id };
      } else server.send(raw);
    });
  });
  const panel = await openMcp(page);
  await panel.getByRole("textbox", { name: "Command", exact: true }).fill("node");
  await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
  await expect(panel.getByText("Connected in 5ms · 2 tools, 0 resources, 0 prompts", { exact: true })).toBeVisible();
  await panel.getByRole("textbox", { name: "Command", exact: true }).fill("nonexistent-command");
  await screenshot(page, "mcp-stale-test-result");
  await expect(panel.getByText("Connected in 5ms · 2 tools, 0 resources, 0 prompts", { exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
  await expect.poll(() => pending?.id).toBeDefined();
  await panel.getByRole("textbox", { name: "Command", exact: true }).fill("another-command");
  pending!.socket.send(JSON.stringify({ type: "response", id: pending!.id, ok: true, result }));
  await expect(panel.getByRole("button", { name: "Test Connection", exact: true })).toBeEnabled();
  await expect(panel.getByText("Connected in 5ms · 2 tools, 0 resources, 0 prompts", { exact: true })).toHaveCount(0);
});
