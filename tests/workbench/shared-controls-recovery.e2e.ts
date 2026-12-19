import { expect, test } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

test.beforeEach(async ({ page }) => {
  await page.route("**/shared-controls-fixture", (route) => route.fulfill({contentType:"text/html", body:'<!doctype html><div id="app"></div>'}));
  await page.goto("/shared-controls-fixture");
  await page.evaluate(async () => (await import("/tests/shared-controls.fixture.ts")).mount());
});

test("notice focus method moves keyboard focus to its message", async ({page}) => {
  await page.evaluate(async () => (await import("/tests/shared-controls.fixture.ts")).focusNotice());
  if (process.env.CONTROLS_SCREENSHOT) await page.screenshot({path: process.env.CONTROLS_SCREENSHOT});
  await expect(page.getByRole("status")).toBeFocused();
});

test("completed command reveals final output after reading older running output", async ({page}) => {
  await page.locator(".tl-head").click();
  const output = page.locator(".tool-output");
  await output.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => output.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await output.evaluate(el => { el.scrollTop = 20; el.dispatchEvent(new Event("scroll")); });
  await page.evaluate(async () => (await import("/tests/shared-controls.fixture.ts")).finish());
  await expect.poll(() => output.evaluate(el => el.scrollTop)).toBe(20);
  await expect(output).toContainText("FINAL RESULT");
});
