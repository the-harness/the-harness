import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("thinking controls keep model choices reachable in a short viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 180 });
  await page.route("**/responsive-model-picker", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("/responsive-model-picker");
  await page.evaluate(async () => (await import("/tests/responsive-model-picker.fixture.ts")).mount());
  await page.getByRole("button", { name: "Select model" }).click();
  const popup = page.locator(".model-picker-popup");
  await expect(popup).toBeVisible();
  const directory = process.env.HARNESS_RESPONSIVE_SCREENSHOTS;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: join(directory, "short-model-picker.png"), animations: "disabled" });
  }
  await expect.poll(() => page.locator(".model-picker-list").evaluate((list) => list.clientHeight)).toBeGreaterThan(28);
  const choice = page.getByRole("treeitem", { name: "Plain model", exact: true });
  await choice.scrollIntoViewIfNeeded();
  await choice.click();
  await expect(popup).toBeHidden();
  await expect(page.getByRole("button", { name: "Select model" })).toContainText("Plain model");
});
