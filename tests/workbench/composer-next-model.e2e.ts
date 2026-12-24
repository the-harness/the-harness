import { expect, test } from "./fixtures.ts";
import { capture, fixture, open } from "./composer-next-helpers.ts";

test("model results and thinking controls fit a short viewport", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 320 });
  await open(page, "models");
  await fixture(page, "smallModels");
  await page.getByRole("button", { name: "Select model", exact: true }).click();
  const popup = page.getByRole("dialog", { name: "Select model", exact: true });
  await expect(popup).toBeVisible();
  await capture(page, "model-short-viewport");
  const bounds = await popup.boundingBox();
  const level = await popup.getByRole("radio", { name: "Max", exact: true }).boundingBox();
  expect(level!.y + level!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height);
  expect(level!.y + level!.height).toBeLessThanOrEqual(312);
});
