import { expect, type Page } from "./component-fixtures.ts";

export async function open(page: Page, mode: string) {
  await page.goto(`/tests/mount.html?entry=/tests/provider-ux-audit.fixture.ts&mode=${mode}`);
  await expect(page.getByRole("heading", { name: "Synthetic provider UX audit" })).toBeVisible();
}
export async function addModel(page: Page, id: string) {
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  await page.getByRole("textbox", { name: "Model ID", exact: true }).fill(id);
  await page.getByRole("button", { name: "Add", exact: true }).click();
}

