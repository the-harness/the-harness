import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(120_000);
async function open(page: Page, query = "") {
  await page.goto(`/tests/settings-main-audit.fixture.html${query}`);
  await expect(page.getByRole("searchbox", { name: "Search settings" })).toBeVisible();
}
async function capture(page: Page, name: string) {
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/${name}.png` });
}

test("Settings search accepts contributed category IDs containing quotes", async ({ page }) => {
  await open(page, "?quoted");
  await page.getByRole("searchbox").fill("workspace notes");
  await capture(page, "settings-quoted-category");
  await expect(page.getByRole("button", { name: "Plugin notes (1)", exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("3 settings");
});

test("Settings returns to all categories when the active contribution is removed", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Temporary", exact: true }).click();
  await page.evaluate(() => import("/tests/settings-main-audit.fixture.ts").then((fixture) => fixture.unregisterTemporary()));
  await capture(page, "settings-removed-category");
  await expect(page.getByRole("button", { name: "All settings", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("combobox", { name: "Color theme", exact: true })).toBeVisible();
});

test("Settings search Down reaches matching multiline controls", async ({ page }) => {
  await open(page);
  const search = page.getByRole("searchbox");
  await search.fill("workspace notes");
  await search.press("ArrowDown");
  await capture(page, "settings-multiline-focus");
  await expect(page.getByRole("textbox", { name: "Workspace notes" }).first()).toBeFocused();
});

test("Settings search leaves modified Down gestures in the search input", async ({ page }) => {
  await open(page);
  const search = page.getByRole("searchbox");
  await search.fill("color theme");
  await search.press("Shift+ArrowDown");
  await capture(page, "settings-modified-down");
  await expect(search).toBeFocused();
});

test("Settings leaves modified find shortcuts to their own handlers", async ({ page }) => {
  await open(page);
  const theme = page.getByRole("combobox", { name: "Color theme", exact: true });
  await theme.focus();
  await theme.dispatchEvent("keydown", { key: "f", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
  await capture(page, "settings-modified-find");
  await expect(theme).toBeFocused();
});

test("narrow short Settings reserves visible space for setting controls", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 240 });
  await page.goto("/");
  await expect(page.locator("#app[data-v-app] .app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Layout", exact: true }).click();
  const results = settings.getByRole("region", { name: "Settings results" });
  await capture(page, "settings-short-narrow");
  expect((await results.boundingBox())!.height).toBeGreaterThan(26);
  const sidebar = settings.getByRole("combobox", { name: "Primary sidebar", exact: true });
  await sidebar.scrollIntoViewIfNeeded();
  await expect(sidebar).toBeInViewport({ ratio: 1 });
});
