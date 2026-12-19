import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("editor context menu fits when neither horizontal side has enough room", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await waitForWorkbench(page);
  const header = page.locator(".dv-tabs-and-actions-container").first();
  await expect(header).toBeVisible();
  const menu = page.getByRole("menu", { name: "Editor tab actions", exact: true });
  for (const x of [176, 48, 304]) {
    await page.mouse.click(x, 52, { button: "right" });
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => {
      const box = await menu.boundingBox();
      return !!box && box.x >= 8 && box.x + box.width <= 312;
    }).toBe(true);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
});
