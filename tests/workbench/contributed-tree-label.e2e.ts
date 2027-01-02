import { expect, test } from "./component-fixtures.ts";

test.setTimeout(120_000);

test("long contributed tree labels leave room for the twistie and description", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-tree-label.fixture.ts");
  const row = page.locator(".vc-tree-row");
  await expect(row).toBeVisible();
  const widths = await row.evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.width);
  expect(await page.locator(".vc-tree-description").evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(35);
});
