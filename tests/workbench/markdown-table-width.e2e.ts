import { expect, test } from "./fixtures.ts";

test("wide tables can use the transcript width and return to the prose width", async ({ page }) => {
  await page.route("**/markdown-table-fixture", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("/markdown-table-fixture");
  await page.evaluate(async () =>
    (await import("/tests/chat-detail-polish.fixture.ts")).mountWideTable(),
  );
  const table = page.locator(".md-table-shell");
  await expect(table.locator("table")).toBeVisible();
  await table.hover();
  const originalWidth = await table.evaluate((el) => el.clientWidth);
  await page.getByRole("button", { name: "Widen table", exact: true }).click();
  await expect.poll(() => table.evaluate((el) => el.clientWidth)).toBeGreaterThan(originalWidth + 40);
  await expect.poll(() => table.evaluate((el) => {
    const viewport = el.closest(".transcript")!.getBoundingClientRect();
    const bounds = el.getBoundingClientRect();
    return bounds.left >= viewport.left && bounds.right <= viewport.right;
  })).toBe(true);
  await page.getByRole("button", { name: "Restore table width", exact: true }).click();
  await expect.poll(() => table.evaluate((el) => el.clientWidth)).toBe(originalWidth);
});
