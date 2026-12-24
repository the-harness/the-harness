import { expect, test } from "./fixtures.ts";
import { open, capture, addModel } from "./provider-ux-audit-helpers.ts";

test("removing an unsaved starred model does not save an orphan favorite", async ({ page }) => {
  await open(page, "new");
  await page.getByLabel("API base URL", { exact: true }).fill("https://audit.example.com");
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Auto-load model catalog" }).uncheck();
  await addModel(page, "removed-model");
  await page.getByRole("button", { name: "Star removed-model", exact: true }).click();
  await page.getByRole("button", { name: "Remove removed-model", exact: true }).click();
  await addModel(page, "kept-model");
  await page.getByRole("button", { name: "Add Provider", exact: true }).click();
  await expect(page.getByLabel("Provider saves")).toHaveText("Provider saves: 1");
  await capture(page, "orphan-favorite");
  await expect(page.getByLabel("Saved stars")).toHaveText("[]");
});

test("provider model mutations are disabled while saving the submitted snapshot", async ({ page }) => {
  await open(page, "saving");
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled();
  await capture(page, "saving-controls");
  await expect(page.getByRole("button", { name: "Add model", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remove Model 0", exact: true })).toBeDisabled();
});


test("deselecting an unsaved starred catalog model does not save an orphan favorite", async ({ page }) => {
  await open(page, "new");
  await page.getByLabel("API base URL", { exact: true }).fill("https://audit.example.com");
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Auto-load model catalog" }).uncheck();
  await page.getByRole("button", { name: "Refresh models", exact: true }).click();
  const checkbox = page.getByRole("checkbox", { name: /Model 0 model-0/ });
  await checkbox.check();
  await page.getByRole("button", { name: "Star Model 0", exact: true }).click();
  await checkbox.uncheck();
  await addModel(page, "kept-model");
  await page.getByRole("button", { name: "Add Provider", exact: true }).click();
  await expect(page.getByLabel("Provider saves")).toHaveText("Provider saves: 1");
  await capture(page, "orphan-checkbox");
  await expect(page.getByLabel("Saved stars")).toHaveText("[]");
});
