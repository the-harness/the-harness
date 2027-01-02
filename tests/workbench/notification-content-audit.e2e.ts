import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });
async function mount(page: Page) {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/notification-content-audit.fixture.ts"));
}

test("keyboard-focused notifications have an accessible name", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Open toast", exact: true }).press("Enter");
  const toast = page.locator(".ui-notification-toast");
  await expect(page.getByRole("button", { name: "Expand notification" })).toHaveCount(0);
  await toast.focus();
  await expect(toast).toHaveAccessibleName("Review workspace changes");
});

test("dismissing the final focused toast restores the previous control", async ({ page }) => {
  await mount(page);
  const opener = page.getByRole("button", { name: "Open toast", exact: true });
  await opener.focus();
  await opener.press("Enter");
  const close = page.getByRole("button", { name: "Dismiss notification" });
  await close.focus();
  await close.press("Enter");
  await expect(opener).toBeFocused();
});

for (const kind of ["toast", "modal"]) test(`${kind} action labels remain readable on a narrow screen`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await mount(page);
  await page.getByRole("button", { name: `Open ${kind}-action`, exact: true }).press("Enter");
  const content = kind === "modal" ? page.getByRole("alertdialog") : page.locator(".ui-notification-toast");
  expect(await content.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const button = content.getByRole("button").filter({ hasText: "ContinueWith" });
  const bounds = (await button.boundingBox())!;
  const container = (await content.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(container.x);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(container.x + container.width);
  expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("short multiline notifications can be expanded without truncating their lines", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Open multiline", exact: true }).press("Enter");
  const message = page.locator(".ui-notification-message");
  const collapsed = (await message.boundingBox())!.height;
  await expect(page.getByRole("button", { name: "Expand notification" })).toBeVisible();
  await page.getByRole("button", { name: "Expand notification" }).press("Enter");
  expect((await message.boundingBox())!.height).toBeGreaterThan(collapsed);
});

test("notification expansion exposes its state to assistive technology", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Open detail", exact: true }).press("Enter");
  const expand = page.getByRole("button", { name: "Expand notification" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.press("Enter");
  await expect(page.getByRole("button", { name: "Collapse notification" })).toHaveAttribute("aria-expanded", "true");
});

