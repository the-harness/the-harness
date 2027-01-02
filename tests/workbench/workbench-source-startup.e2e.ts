import { expect, test } from "./fixtures.ts";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";

test("source workbench starts without module parse errors", async ({ page }) => {
  const errors = await captureBrowserErrors(page);
  await page.goto("/");
  await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  expect(await errors()).toEqual([]);
});
