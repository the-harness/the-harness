import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/model-settings-next.fixture.ts";
const evidence = "temp/artifacts/web-ux-next/models";
async function open(page: Page, mode = "editor") {
  await page.goto(`/tests/model-settings-next.fixture.html?mode=${mode}`);
  await expect(page.getByRole("heading", { name: "Model settings regression audit" })).toBeVisible();
  await expect(page.locator("#app[data-v-app]")).toBeVisible();
}
async function capture(page: Page, name: string) {
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}-${process.env.UX_BEFORE ? "before" : "after"}.png`, fullPage: true, animations: "disabled" });
}
async function add(page: Page, id: string) {
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  await page.getByRole("textbox", { name: "Model ID", exact: true }).fill(id);
  await page.getByRole("button", { name: "Add", exact: true }).click();
}

test("provider save waits for the open model quick-add draft", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  await page.getByRole("textbox", { name: "Model ID", exact: true }).fill("pending-model");
  await capture(page, "quick-add-draft");
  await expect(page.getByRole("button", { name: "Save Changes", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByLabel("Saved models", { exact: true })).toContainText("pending-model");
});

test("switching to manual mode does not save favorites for absent automatic models", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await open(page, "new");
  await page.getByLabel("API base URL", { exact: true }).fill("https://new.example.com");
  await page.getByRole("button", { name: "Star Model 0", exact: true }).click();
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Auto-load model catalog", exact: true }).uncheck();
  await add(page, "manual-survivor");
  await page.getByRole("button", { name: "Add Provider", exact: true }).click();
  await expect(page.getByLabel("Saved", { exact: true })).toHaveText("true");
  await capture(page, "automatic-star-manual-save");
  await expect(page.getByLabel("Saved favorites", { exact: true })).toHaveText("[]");
});

test("a pending catalog refresh does not announce a false empty search result", async ({ page }) => {
  await open(page, "loading");
  await expect(page.locator(".model-row")).toHaveCount(10);
  await page.getByRole("searchbox", { name: "Search models", exact: true }).fill("Upcoming");
  await page.getByRole("button", { name: "Refresh models", exact: true }).click();
  await expect(page.getByRole("region", { name: "Models", exact: true }).getByText("Loading models…", { exact: true })).toBeVisible();
  await capture(page, "pending-search");
  await expect(page.getByText("No models match “Upcoming”.", { exact: true })).toHaveCount(0);
  await page.evaluate(async (path) => (await import(path)).finish(), fixture);
  await expect(page.getByText("Upcoming model", { exact: true })).toBeVisible();
});

test("a failed available-model listing shows an actionable retry", async ({ page }) => {
  await open(page, "panel-partial");
  await expect(page.getByRole("button", { name: /^First Provider/ })).toBeVisible();
  await capture(page, "partial-provider-sources");
  await expect(page.getByRole("alert")).toContainText("Model listing unavailable");
  await page.evaluate(async (path) => (await import(path)).repairSources(), fixture);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("region", { name: "From host", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("narrow provider lists keep long model names and identifiers readable", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 850 });
  await open(page, "narrow");
  const row = page.locator(".model-row").first();
  const name = row.locator(".model-name");
  const id = row.locator(".model-id");
  await capture(page, "narrow-model-identifiers");
  for (const text of [name, id]) {
    expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
