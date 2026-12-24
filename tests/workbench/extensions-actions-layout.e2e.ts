import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

async function openExtensions(page: import("@playwright/test").Page) {
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    let streamId: string | undefined;
    socket.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.path === "/@scope/harness%3Aextensions/stream/state-sync:extensions.extensions") streamId = frame.id;
      server.send(raw);
    });
    server.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:data" && frame.id === streamId && frame.data.type === "snapshot") {
        frame.data.snapshot.value = [{
          id: "audit.actions", name: "Workspace Tools", version: "1.0.0", activeVersion: "1.0.0",
          description: "Extension management actions", enabled: true, state: "enabled",
          source: { $variants: ["harness:extensions:folder"], path: "/workspace/extensions/tools" },
        }];
        socket.send(stringifyJsonFrame(frame));
      } else socket.send(raw);
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/extensions-actions.fixture.ts")).installActions());
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open details for Workspace Tools", exact: true })).toBeVisible({ timeout: 30000 });
}

async function evidence(page: import("@playwright/test").Page, name: string) {
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/${name}.png`, animations: "disabled" });
}

test("long extension update action labels remain inside the sidebar", async ({ page }) => {
  await openExtensions(page);
  const row = page.locator(".extension-row").filter({ has: page.getByRole("button", { name: "Open details for Workspace Tools", exact: true }) });
  await expect(row).toBeVisible();
  await evidence(page, "extension-update");
  await expect.poll(() => row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const update = row.getByRole("button", { name: /^Update to / });
  await expect(update).toBeVisible();
  await expect(update).toHaveAttribute("title", /^Update to /);
  await expect(row.getByRole("button", { name: "Manage Workspace Tools", exact: true })).toBeInViewport();
  await update.click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/extensions-actions.fixture.ts")).callCount())).toBe(1);
});

test("extension details management submenus expose and run their actions", async ({ page }) => {
  await openExtensions(page);
  await page.getByRole("button", { name: "Open details for Workspace Tools", exact: true }).click();
  const details = page.locator(".extension-details");
  await details.getByRole("button", { name: "Workspace Tools", exact: true }).click();
  await evidence(page, "extension-submenu");
  await expect(page.getByRole("menuitem", { name: "Inspect Extension", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Inspect Extension", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/extensions-actions.fixture.ts")).callCount())).toBe(1);
});
