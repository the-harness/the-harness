import { expect, test, waitForWorkbench } from "./fixtures.ts";

test.setTimeout(120_000);

test("settings categories support arrow and boundary keyboard navigation", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  const categories = settings.getByRole("navigation", { name: "Settings categories" });
  const all = categories.getByRole("button", { name: "All settings", exact: true });
  const appearance = categories.getByRole("button", { name: "Appearance", exact: true });
  await all.click();
  await all.press("ArrowDown");
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/07-category-navigation.png` });
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveAttribute("aria-pressed", "true");
  await appearance.press("Home");
  await expect(categories.getByRole("button").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(categories.getByRole("button").last()).toBeFocused();
});
