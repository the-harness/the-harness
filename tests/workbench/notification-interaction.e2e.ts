import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

async function mount(page: Page) {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/ui-notification-polish.fixture.ts"));
}
async function show(page: Page, options: import("../../packages/ui-notifications/src/index.ts").NotificationOptions) {
  await page.evaluate(async options => (await import("/tests/ui-notification-polish.fixture.ts")).showCustom(options), options);
}
test("notification navigation preserves composition and modified keys", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/ui-notification-polish.fixture.ts")).showNotifications());
  const close = page.getByRole("button", { name: "Dismiss notification" }).first();
  await close.focus();
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { ctrlKey: true }]) {
    await close.dispatchEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true, ...extra });
    await expect(close).toBeFocused();
  }
  await close.press("ArrowDown");
  await expect(page.locator(".ui-notification-toast").nth(1)).toBeFocused();
});
test("dismissing a focused notification moves focus to the next notification", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/ui-notification-polish.fixture.ts")).showNotifications());
  const toasts = page.locator(".ui-notification-toast");
  const close = toasts.first().getByRole("button", { name: "Dismiss notification" });
  await close.focus();
  await close.press("Enter");
  await expect(toasts).toHaveCount(1);
  await expect(toasts).toBeFocused();
});
test("confirmation keeps background notifications available to read", async ({ page }) => {
  await mount(page);
  await show(page, { message: "Workspace updated", severity: "info", actions: [], durationMs: 350 });
  await show(page, { message: "Confirm update", severity: "warning", actions: ["Proceed"], modal: true });
  await page.waitForTimeout(800);
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator(".ui-notification-toast")).toBeVisible();
  await expect(page.locator(".ui-notification-toast")).toBeHidden({ timeout: 2000 });
});
