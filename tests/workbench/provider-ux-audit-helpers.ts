import { mkdirSync } from "node:fs";
import { expect, type Page } from "./fixtures.ts";

export async function open(page: Page, mode: string) {
  await page.goto(`/tests/provider-ux-audit.fixture.html?mode=${mode}`);
  await expect(page.getByRole("heading", { name: "Synthetic provider UX audit" })).toBeVisible();
}
export async function capture(page: Page, name: string) {
  mkdirSync("temp/artifacts/provider-ux-audit", { recursive: true });
  await page.screenshot({ path: `temp/artifacts/provider-ux-audit/${name}-${process.env.UX_BEFORE ? "before" : "after"}.png`, fullPage: true });
}
export async function addModel(page: Page, id: string) {
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  await page.getByRole("textbox", { name: "Model ID", exact: true }).fill(id);
  await page.getByRole("button", { name: "Add", exact: true }).click();
}

