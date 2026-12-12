import { expect, test } from "./fixtures.ts";
import { open, capture } from "./provider-ux-audit-helpers.ts";

test("provider clears a previous catalog as soon as connection settings change", async ({ page }) => {
  await open(page, "race");
  await expect(page.locator(".model-row")).toHaveCount(10);
  await page.getByLabel("API base URL", { exact: true }).fill("https://changed.example.com");
  await capture(page, "connection-catalog");
  expect(await page.getByText("Model 9", { exact: true }).count()).toBe(0);
  await expect(page.getByText("Changed model", { exact: true })).toBeVisible();
});

test("provider discovers public catalogs when connection settings change without a key", async ({ page }) => {
  await open(page, "public");
  await expect(page.getByLabel("Catalog requests")).toHaveText("Catalog requests: 1");
  await page.getByLabel("API base URL", { exact: true }).fill("https://changed.example.com");
  await page.waitForTimeout(700);
  await capture(page, "public-catalog");
  await expect(page.getByLabel("Catalog requests")).toHaveText("Catalog requests: 2");
  await expect(page.getByText("Changed model", { exact: true })).toBeVisible();
});

test("manual catalog select all only selects models matching the filter", async ({ page }) => {
  await open(page, "manual");
  await page.getByRole("button", { name: "Refresh models", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search models" }).fill("Model 3");
  await page.getByRole("button", { name: "Select all", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search models" }).clear();
  await capture(page, "filtered-selection");
  await expect(page.locator(".configured-models .model-row")).toHaveCount(1);
  await expect(page.getByRole("checkbox", { name: /Model 3/ })).toBeChecked();
});

test("manual catalog refresh announces loading status", async ({ page }) => {
  await open(page, "loading");
  await page.getByRole("button", { name: "Refresh models", exact: true }).click();
  await expect(page.getByRole("button", { name: "Refresh models", exact: true })).toBeDisabled();
  await capture(page, "manual-loading");
  await expect(page.getByRole("region", { name: "Models", exact: true }).getByRole("status")).toHaveText("Loading models…");
});

