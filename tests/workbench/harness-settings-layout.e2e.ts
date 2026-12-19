import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("Harness status and connection actions stay separate in narrow settings", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "stream:open" && frame.path === "/stream/state-sync:gateway.catalog") {
        const data = JSON.stringify({ type: "snapshot", snapshot: { value: {
          defaultHarnessId: "local",
          items: [{
            harnessId: "local", name: "Local", kind: "local", status: "connected",
            location: "remote-host.example.com/workspaces/development",
          }, {
            harnessId: "offline", name: "Offline", kind: "ssh", status: "error",
            error: "Connection failed: /remote/workspace/very-long-unbroken-directory-name",
          }],
        } } });
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data }));
      } else {
        server.send(raw);
      }
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Manage", exact: true }).press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("button", { name: "Harnesses", exact: true }).click();
  const rows = dialog.locator(".harnesses-row");
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    const actions = (await row.locator(".harnesses-row-actions").boundingBox())!;
    const main = (await row.locator(".harnesses-row-main").boundingBox())!;
    for (const label of await row.locator(".harnesses-row-title > *").all()) {
      const bounds = (await label.boundingBox())!;
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(actions.x - 1);
    }
    expect(await row.locator(".harnesses-row-main").evaluate((el) => el.scrollWidth))
      .toBeLessThanOrEqual(Math.ceil(main.width));
  }
});
