import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("opening the bottom panel exits an exclusive narrow sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Conversations", exact: true }).click();
  await expect(page.locator('[data-workbench-part="left"]')).toBeVisible();
  await expect(page.locator(".editor-part")).toBeHidden();
  await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
  if (process.env.SHELL_EVIDENCE) await page.screenshot({ path: process.env.SHELL_EVIDENCE });
  await expect(page.locator('[data-workbench-part="below"]')).toBeVisible();
  await expect(page.locator(".editor-part")).toBeVisible();
});
