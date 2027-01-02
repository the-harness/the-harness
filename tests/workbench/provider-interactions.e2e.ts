import { expect, test, type Page } from "./component-fixtures.ts";

const fixture = "/tests/provider-interactions.fixture.ts";
async function open(page: Page, mode = "editor") {
  await page.goto(`/tests/mount.html?entry=/tests/provider-interactions.fixture.ts&mode=${mode}`);
  await expect(page.getByRole("heading", { name: "Provider interaction audit" })).toBeVisible();
  await expect(page.locator("#app[data-v-app]")).toBeVisible();
}
async function finish(page: Page) {
  await page.evaluate(async (path) => (await import(path)).finish(), fixture);
}

test("adding a model returns keyboard focus to Add model", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  await page.getByRole("textbox", { name: "Model ID", exact: true }).fill("custom-model");
  await page.getByRole("textbox", { name: "Model ID", exact: true }).press("Enter");
  await expect(page.getByRole("button", { name: "Remove custom-model", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add model", exact: true })).toBeFocused();
});

test("removing a model keeps keyboard focus in the model list", async ({ page }) => {
  await open(page);
  const remove = page.getByRole("button", { name: "Remove Model 0", exact: true });
  await remove.focus();
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove Model 1", exact: true })).toBeFocused();
});

test("provider delete confirmation keeps keyboard focus on its available actions", async ({ page }) => {
  await open(page);
  const remove = page.getByRole("button", { name: "Delete Provider", exact: true });
  await remove.focus();
  await remove.press("Enter");
  const keep = page.getByRole("button", { name: "Keep", exact: true });
  await expect(keep).toBeVisible();
  await expect.soft(keep).toBeFocused();
  await keep.focus();
  await keep.press("Enter");
  await expect.soft(remove).toBeFocused();
});

for (const operation of ["save", "remove"] as const) {
  test(`provider Back is disabled during a pending ${operation}`, async ({ page }) => {
    await open(page, `panel-${operation}`);
    await page.getByRole("button", { name: /^First Provider/ }).click();
    if (operation === "save") await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    else {
      await page.getByRole("button", { name: "Delete Provider", exact: true }).click();
      await page.getByRole("button", { name: "Confirm Delete", exact: true }).click();
    }
    await expect(page.getByLabel(operation === "save" ? "Provider saves" : "Provider removals", { exact: true })).toHaveText("1");
    await expect(page.getByRole("button", { name: "Back to providers", exact: true })).toBeDisabled();
    await finish(page);
    await expect(page.getByRole("heading", { name: "Model Providers", exact: true })).toBeVisible();
  });
}

test("host execution choices communicate the global pending state", async ({ page }) => {
  await open(page, "execution");
  await page.getByRole("group", { name: "Execution target for First Host" }).getByRole("button", { name: "Proxy", exact: true }).click();
  await expect(page.getByLabel("Execution changes", { exact: true })).toHaveText("1");
  const second = page.getByRole("group", { name: "Execution target for Second Host" }).getByRole("button", { name: "Proxy", exact: true });
  await expect(second).toBeDisabled();
  await finish(page);
  await expect(second).toBeEnabled();
});

test("model stars are disabled until saved favorites are available", async ({ page }) => {
  await open(page, "favorite-loading");
  const star = page.getByRole("button", { name: "Star Model 0", exact: true });
  await expect(star).toBeDisabled();
  await page.evaluate(async (path) => (await import(path)).loadFavorites(), fixture);
  await expect(star).toBeEnabled();
  await star.click();
  await expect(page.getByRole("button", { name: "Unstar Model 0", exact: true })).toBeVisible();
});

test("provider creation reports favorites that could not be saved", async ({ page }) => {
  await open(page, "favorite-error");
  await page.getByLabel("API base URL", { exact: true }).fill("https://new.example.com");
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Auto-load model catalog" }).uncheck();
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  await page.getByRole("textbox", { name: "Model ID", exact: true }).fill("custom-model");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Star custom-model", exact: true }).click();
  await page.getByRole("button", { name: "Add Provider", exact: true }).click();
  await expect(page.getByLabel("Saved", { exact: true })).toHaveText("true");
  await expect(page.getByText("Provider saved, but some model stars could not be saved.", { exact: true })).toBeVisible();
});

test("filtered manual catalog reports the matching available count", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Refresh models", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search models", exact: true }).fill("Model 3");
  await expect(page.locator(".catalog-choices li")).toHaveCount(1);
  await expect(page.locator(".manual-catalog > header")).toContainText("Available (1 / 10)");
});
