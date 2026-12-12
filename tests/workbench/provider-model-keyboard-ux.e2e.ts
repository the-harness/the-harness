import { expect, test } from "./fixtures.ts";
import { open, capture } from "./provider-ux-audit-helpers.ts";

test("model search Enter does not submit the provider form", async ({ page }) => {
  await open(page, "filter");
  const search = page.getByRole("searchbox", { name: "Search models" });
  await search.fill("Model 3");
  await search.press("Enter");
  await capture(page, "search-enter");
  await expect(page.getByLabel("Provider saves")).toHaveText("Provider saves: 0");
  await expect(search).toBeFocused();
});

test("model quick add keeps composition Enter inside the input", async ({ page }) => {
  await open(page, "manual");
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Model ID", exact: true });
  await input.fill("composing-model");
  const canceled = await input.evaluate((element) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  await capture(page, "composition-enter");
  expect(canceled).toBe(false);
  await expect(input).toBeVisible();
  await expect(page.locator(".configured-models .model-row")).toHaveCount(0);
  await input.press("Enter");
  await expect(page.locator(".configured-models .model-row")).toHaveCount(1);
});

test("canceling model quick add returns keyboard focus to Add model", async ({ page }) => {
  await open(page, "manual");
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  await page.getByRole("textbox", { name: "Model ID", exact: true }).press("Escape");
  await capture(page, "quick-add-focus");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "narrow-quick-add-focus");
  await expect(page.getByRole("button", { name: "Add model", exact: true })).toBeFocused();
});
