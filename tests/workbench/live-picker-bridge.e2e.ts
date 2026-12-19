import { expect, test } from "./fixtures.ts";

const fixture = "/tests/live-picker-bridge.fixture.ts";
test.beforeEach(async ({ page }) => {
  await page.route("**/live-picker-bridge-fixture", route =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/live-picker-bridge-fixture");
});

test("retiring extension pickers retains only one host event router", async ({ page }) => {
  expect(await page.evaluate(async path => (await import(path)).retireMany(), fixture)).toEqual({
    commands: ["__win.quickPick"], active: null,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("picker disposal waits for each preceding main-thread acknowledgement", async ({ page }) => {
  expect(await page.evaluate(async path => (await import(path)).ordered(), fixture)).toEqual([
    "window.showLiveQuickPick",
  ]);
  expect(await page.evaluate(async path => (await import(path)).acknowledge(), fixture)).toEqual({
    calls: ["window.showLiveQuickPick", "window.updateQuickPick", "window.hideLiveQuickPick", "window.disposeLiveQuickPick"],
    active: null,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a live picker releases replaced repository items and buttons", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).replaceDynamicItems(), fixture);
  await expect(page.getByRole("option", { name: "Repository 49", exact: true })).toBeVisible();
  await expect.poll(async () => {
    await page.requestGC();
    return page.evaluate(async path => (await import(path)).retained(), fixture);
  }).toEqual({ item: false, button: false });
  await page.evaluate(async path => (await import(path)).close(), fixture);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
