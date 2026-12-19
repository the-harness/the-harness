import { expect, test } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

test.beforeEach(async ({ page }) => {
  await page.route("**/common-narrow-fixture", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("/common-narrow-fixture");
  await page.evaluate(async () => (await import("/tests/common-narrow.fixture.ts")).mount());
});

test("active icon toggles expose their pressed state", async ({ page }) => {
  const toggle = page.getByRole("button", { name: "Show hidden files" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
});

test("long pane title preserves the count within its header", async ({ page }) => {
  const header = page.locator("summary");
  const box = (await header.boundingBox())!;
  const count = (await header.locator(".count-badge").boundingBox())!;
  expect(count.x + count.width).toBeLessThanOrEqual(box.x + box.width);
});

test("Windows file paths show their basename in read and edit tool rows", async ({ page }) => {
  if (process.env.COMMON_SCREENSHOT) {
    await page.screenshot({ path: process.env.COMMON_SCREENSHOT });
  }
  await expect(page.locator(".tl-head .tl-file")).toHaveText(["example.ts", "example.ts"]);
  await page.locator(".tl-head").nth(0).click();
  await page.locator(".tl-head").nth(1).click();
  await expect(page.locator(".tool-panel-path")).toHaveText([
    "C:\\workspace\\src\\example.ts", "C:\\workspace\\src\\example.ts",
  ]);
});
