import { expect, test, type WebSocketRoute } from "./fixtures.ts";

test("keeps global settings mounted and routes Harness settings to the selected catalog entry", async ({ page }) => {
  const catalog = Promise.withResolvers<{ socket: WebSocketRoute; id: string }>();
  const writes: { target: string; body: unknown }[] = [];
  function snapshot(socket: WebSocketRoute, id: string, value: unknown) {
    const data = JSON.stringify({ type: "snapshot", snapshot: { value } });
    socket.send(JSON.stringify({ type: "stream:data", id, data }));
  }

  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      const { type, path, id } = frame;
      const target = frame.harnessId ?? "workbench";
      const reply = (value: unknown) => socket.send(JSON.stringify({
        type: "response", id, ok: true, result: JSON.stringify(value),
      }));
      if (type === "stream:open" && path === "/stream/state-sync:gateway.catalog") {
        catalog.resolve({ socket, id });
      } else if (type === "stream:open" && path.endsWith("/stream/state-sync:kimiPlugins.marketplaceConfig")) {
        snapshot(socket, id, { marketplaceUrl: `https://${target}.example/catalog`, autoUpdate: true });
      } else if (type === "request" && path.endsWith("/rpc/kimiPlugins.setMarketplaceConfig")) {
        writes.push({ target, body: JSON.parse(frame.body) });
        reply(undefined);
      } else if (type === "stream:open" && path === "/stream/state-sync:modelSelection.models") {
        snapshot(socket, id, [{ id: `${target}-model`, name: `${target} model`, provider: `${target}-provider` }]);
      } else if (type === "request" && path === "/rpc/modelProviders.list") {
        reply([]);
      } else if (type === "request" && path === "/rpc/mcp.list") {
        reply([{
          id: "example", name: `${target} MCP`, source: "runtime", readonly: true,
          transport: "stdio", enabled: true, status: "connected", tools: [], resourcesCount: 0, promptsCount: 0,
        }]);
      } else {
        delete frame.harnessId;
        server.send(JSON.stringify(frame));
      }
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Manage", exact: true }).press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const target = dialog.getByRole("combobox", { name: "Target", exact: true });
  const model = dialog.getByRole("combobox", { name: "Default model" });
  const marketplace = dialog.getByRole("textbox", { name: "Kimi Plugin Marketplace URL" });
  await expect(model).toHaveText("workbench model");
  await expect(marketplace).toHaveCount(0);
  const globalModelControl = await model.elementHandle();

  const { socket, id } = await catalog.promise;
  function publish(names: string[], offline?: string) {
    snapshot(socket, id, {
      defaultHarnessId: names[0],
      items: names.map((harnessId) => ({
        harnessId, name: harnessId, kind: "test", status: harnessId === offline ? "idle" : "connected",
      })),
    });
  }

  publish(["first", "second"]);
  await expect(marketplace).toHaveValue("https://first.example/catalog");
  await target.selectOption("second");
  await expect(marketplace).toHaveValue("https://second.example/catalog");
  await expect(model).toHaveText("workbench model");
  await expect(dialog.getByText("second MCP", { exact: true })).toBeVisible();
  await expect(dialog.getByText("second-provider", { exact: true })).toBeVisible();

  await marketplace.fill("https://edited.example/catalog");
  await marketplace.press("Enter");
  await expect.poll(() => writes).toEqual([{
    target: "second", body: { marketplaceUrl: "https://edited.example/catalog" },
  }]);

  publish(["first", "second"], "second");
  await expect(marketplace).toHaveCount(0);
  await expect(dialog.getByText(/second is offline/).first()).toBeVisible();

  publish(["first"]);
  await expect(marketplace).toHaveCount(0);
  await expect(model).toHaveText("workbench model");
  expect(await globalModelControl!.evaluate((element) => element.isConnected)).toBe(true);
  await target.selectOption("first");
  await expect(marketplace).toHaveValue("https://first.example/catalog");
});
