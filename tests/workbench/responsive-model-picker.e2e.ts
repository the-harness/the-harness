import { expect, test } from "./component-fixtures.ts";

test("thinking controls keep model choices reachable in a short viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 180 });
  await page.goto("/tests/empty.html");
  await page.evaluate(async () => (await import("/tests/responsive-model-picker.fixture.ts")).mount());
  await page.getByRole("button", { name: "Select model" }).click();
  const popup = page.locator(".model-picker-popup");
  await expect(popup).toBeVisible();
  await expect.poll(() => page.locator(".model-picker-list").evaluate((list) => list.clientHeight)).toBeGreaterThan(28);
  const choice = page.getByRole("treeitem", { name: "Plain model", exact: true });
  await choice.scrollIntoViewIfNeeded();
  await choice.click();
  await expect(popup).toBeHidden();
  await expect(page.getByRole("button", { name: "Select model" })).toContainText("Plain model");
});
