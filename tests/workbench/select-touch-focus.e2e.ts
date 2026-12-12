import { expect, test } from "./fixtures.ts";
import { browserName, capture } from "./cross-engine-evidence.ts";

test.use({ browserName, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

test("a touch-opened selector keeps its current option visible and keyboard ready", async ({ page }) => {
  await page.route("**/cross-engine-select", route => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div>',
  }));
  await page.goto("/cross-engine-select");
  await page.evaluate(async () => (await import("/tests/shared-control-audit.fixture.ts")).mount());
  const trigger = page.getByRole("combobox", { name: "Theme", exact: true });
  await trigger.tap();
  const current = page.getByRole("option", { name: "Theme option 45", exact: true });
  await expect(page.getByRole("listbox")).toBeVisible();
  await capture(page, `${browserName}-touch-select`);
  await expect(current).toBeInViewport({ ratio: 1 });
  await expect(current).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("option", { name: "Theme option 46", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveText("Theme option 46");
});
