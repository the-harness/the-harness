import { expect, test } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
const capture = process.env.OVERLAY_CAPTURE;
test.setTimeout(120_000);
test.beforeEach(async ({ page }) => {
  await page.route("**/overlay-audit", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/overlay-audit");
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).mount());
});
test("opening and reopening a palette previews its initial selection", async ({ page }) => {
  await page.getByRole("button", { name: "Open preview palette" }).click();
  if (capture) { mkdirSync(capture, { recursive: true }); await page.screenshot({ path: `${capture}/palette-preview.png` }); }
  await expect(page.getByLabel("Preview count")).toHaveText("Preview count: 1");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open preview palette" }).click();
  await expect(page.getByLabel("Preview count")).toHaveText("Preview count: 2");
});

test("a palette label uses free row width when it has no description or shortcut", async ({ page }) => {
  await page.evaluate(async () => (await import("/tests/overlay-audit.fixture.ts")).showLongPalette());
  if (capture) { mkdirSync(capture, { recursive: true }); await page.screenshot({ path: `${capture}/long-label-palette.png` }); }
  expect(await page.locator(".command-label").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

