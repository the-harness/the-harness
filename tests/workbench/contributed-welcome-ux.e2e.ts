import { expect, test } from "./component-fixtures.ts";

test.setTimeout(120_000);

test("welcome command links decode and forward their argument array", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-welcome-ux.fixture.ts");
  await page.getByRole("button", { name: "Open workspace" }).click();
  await expect(page.locator("output")).toHaveText(JSON.stringify({ command: "extension.open", args: ["workspace alpha", 7] }));
});

test("welcome documentation links render as usable hyperlinks", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-welcome-ux.fixture.ts&mode=links");
  await expect(page.locator(".ext-welcome-view")).toBeVisible();
  await expect(page.getByRole("link", { name: "extension guide" })).toHaveAttribute("href", "https://example.com/guide");
});

test("welcome text with long workspace paths stays inside its view", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-welcome-ux.fixture.ts&mode=overflow");
  await expect(page.locator(".ext-welcome-view")).toBeVisible();
  const sizes = await page.locator(".ext-welcome-view").evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
});
