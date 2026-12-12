import { mkdirSync } from "node:fs";
import { expect, test, type WebSocketRoute } from "./fixtures.ts";

test("Kimi auto update sync preserves an unsaved marketplace URL", async ({ page }) => {
  let state: { socket: WebSocketRoute; id: string } | undefined;
  function snapshot(socket: WebSocketRoute, id: string, autoUpdate: boolean, marketplaceUrl = "https://catalog.example.test") {
    socket.send(JSON.stringify({ type: "stream:data", id, data: JSON.stringify({ type: "snapshot", snapshot: { value: { marketplaceUrl, autoUpdate } } }) }));
  }
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "stream:open" && frame.path === "/stream/state-sync:gateway.catalog") {
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data: JSON.stringify({ type: "snapshot", snapshot: { value: { defaultHarnessId: "local-default", items: [{ harnessId: "local-default", name: "Local fixture", kind: "local", status: "connected" }] } } }) }));
      } else if (frame.type === "stream:open" && frame.path.endsWith("/stream/state-sync:kimiPlugins.marketplaceConfig")) {
        state = { socket, id: frame.id };
        snapshot(socket, frame.id, true);
      } else server.send(raw);
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Manage", exact: true }).press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const input = dialog.getByRole("textbox", { name: "Kimi Plugin Marketplace URL", exact: true });
  await expect(input).toHaveValue("https://catalog.example.test");
  await input.fill("https://draft.example.test/unsaved");
  expect(state).toBeDefined();
  snapshot(state!.socket, state!.id, false);
  await expect(dialog.getByRole("checkbox", { name: "Enable automatic updates", exact: true })).not.toBeChecked();
  const dir = process.env.INTEGRATIONS_EVIDENCE;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/kimi-unsaved-url.png` });
  }
  await expect(input).toHaveValue("https://draft.example.test/unsaved");
  snapshot(state!.socket, state!.id, false, "https://saved.example.test/new");
  await expect(input).toHaveValue("https://saved.example.test/new");
});
