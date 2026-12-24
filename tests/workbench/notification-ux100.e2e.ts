import { expect, test, type Page } from "./fixtures.ts";
import type { NotificationOptions } from "../../packages/ui-notifications/src/index.ts";

test.use({ webServerFromWorkspaceRoot: true });
test.setTimeout(60_000);
async function mount(page: Page) {
  await page.route("**/notification-ux100", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/notification-ux100");
  await page.evaluate(() => import("/tests/notification-ux100.fixture.ts"));
  await expect(page.getByRole("button", { name: "Start progress", exact: true })).toBeVisible();
}
async function show(page: Page, options: NotificationOptions) {
  await page.evaluate(async options => (await import("/tests/notification-ux100.fixture.ts")).show(options), options);
}
async function capture(page: Page, name: string) {
  if (process.env.UX100_CAPTURE) await page.screenshot({ path: `${process.env.UX100_CAPTURE}/${name}.png`, animations: "disabled" });
}

test("a notification menu preserves its toast while the user chooses an action", async ({ page }) => {
  await mount(page);
  await show(page, { message: "Workspace updated", severity: "info", actions: [], durationMs: 500 });
  const toast = page.locator(".ui-notification-toast");
  await toast.getByRole("button", { name: "Dismiss notification" }).press("Shift+F10");
  await expect(page.getByRole("menu", { name: "Notification actions" })).toBeVisible();
  await page.waitForTimeout(1000);
  await capture(page, "menu-reading-time");
  await expect(toast).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Start progress", exact: true }).focus();
  await expect(toast).toBeHidden({ timeout: 2000 });
});

test("a text prompt preserves background notification reading time", async ({ page }) => {
  await mount(page);
  await show(page, { message: "Workspace updated", severity: "info", actions: [], durationMs: 500 });
  await page.evaluate(async () => (await import("/tests/notification-ux100.fixture.ts")).input());
  await expect(page.getByRole("dialog", { name: "Name workspace" })).toBeVisible();
  await page.waitForTimeout(1000);
  await page.getByRole("textbox").press("Escape");
  await page.waitForTimeout(250);
  await capture(page, "input-reading-time");
  await expect(page.locator(".ui-notification-toast")).toBeVisible();
  await expect(page.locator(".ui-notification-toast")).toBeHidden({ timeout: 2000 });
});

test("a long notification can be expanded again after resizing while expanded", async ({ page }) => {
  await mount(page);
  await show(page, { message: "Workspace scan completed with updated files in ".repeat(8), severity: "info", actions: [], durationMs: 0 });
  await page.getByRole("button", { name: "Expand notification" }).click();
  await page.setViewportSize({ width: 640, height: 600 });
  await page.getByRole("button", { name: "Collapse notification" }).click();
  await capture(page, "reexpand-after-resize");
  await expect(page.getByRole("button", { name: "Expand notification" })).toBeVisible();
});

test("cancelling progress returns keyboard focus to the next operation", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => {
    const fixture = await import("/tests/notification-ux100.fixture.ts");
    fixture.startProgress("Scan workspace"); fixture.startProgress("Index files");
  });
  await page.getByRole("button", { name: "Cancel Scan workspace" }).press("Enter");
  await capture(page, "progress-next-focus");
  await expect(page.getByRole("button", { name: "Cancel Index files" })).toBeFocused();
});

test("cancelling the final progress operation returns to its initiating control", async ({ page }) => {
  await mount(page);
  const opener = page.getByRole("button", { name: "Start progress", exact: true });
  await opener.press("Enter");
  await page.getByRole("button", { name: "Cancel Scan workspace" }).press("Enter");
  await capture(page, "progress-return-focus");
  await expect(opener).toBeFocused();
});

test("a keyboard-focused notification exposes severity and detail", async ({ page }) => {
  await mount(page);
  await show(page, { message: "Unable to save workspace", detail: "The workspace directory is read-only.", severity: "error", actions: [], durationMs: 0 });
  const toast = page.locator(".ui-notification-toast");
  await toast.focus();
  await capture(page, "toast-severity-description");
  await expect(toast).toHaveAccessibleDescription("Error notification. The workspace directory is read-only.");
});
