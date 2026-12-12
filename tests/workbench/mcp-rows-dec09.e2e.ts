import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(60_000);
async function open(page: Page, view = "list") {
  await page.goto(`/tests/mcp-rows-dec09.fixture.html?view=${view}`);
  await expect(page.locator("#app[data-v-app] main")).toBeVisible();
}
async function capture(page: Page, name: string) {
  const directory = `temp/artifacts/mcp-rows-dec09/${process.env.UX_BEFORE ? "before" : "after"}`;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}
async function edit(page: Page) {
  await open(page);
  await page.getByRole("button", { name: "Edit server", exact: true }).click();
}

for (const [name, transport, add, remove, key] of [
  ["environment variable", "Stdio", "Add variable", "Remove variable", "Environment variable"],
  ["header", "HTTP", "Add header", "Remove header", "Header"],
] as const) {
  test(`MCP focuses the new ${name} after adding a row`, async ({ page }) => {
    await edit(page);
    await page.getByRole("radio", { name: transport, exact: true }).click();
    await page.getByRole("button", { name: add, exact: true }).click();
    await capture(page, `add-${name.replaceAll(" ", "-")}-focus`);
    await expect(page.getByRole("textbox", { name: `${key} 1 ${name === "header" ? "name" : "key"}`, exact: true })).toBeFocused();
  });
  test(`MCP retains keyboard focus after deleting a ${name} row`, async ({ page }) => {
    await edit(page);
    await page.getByRole("radio", { name: transport, exact: true }).click();
    await page.getByRole("button", { name: add, exact: true }).click();
    await page.getByRole("button", { name: add, exact: true }).click();
    const button = page.getByRole("button", { name: remove, exact: true }).last();
    await button.focus();
    await button.press("Enter");
    await capture(page, `remove-${name.replaceAll(" ", "-")}-focus`);
    await expect(page.getByRole("textbox", { name: `${key} 1 ${name === "header" ? "name" : "key"}`, exact: true })).toBeFocused();
  });
  test(`MCP returns to Add after deleting the final ${name}`, async ({ page }) => {
    await edit(page);
    await page.getByRole("radio", { name: transport, exact: true }).click();
    await page.getByRole("button", { name: add, exact: true }).click();
    const button = page.getByRole("button", { name: remove, exact: true });
    await button.focus();
    await button.press("Enter");
    await expect(page.getByRole("button", { name: add, exact: true })).toBeFocused();
  });

  test(`MCP focuses the following ${name} after deleting an earlier row`, async ({ page }) => {
    await edit(page);
    await page.getByRole("radio", { name: transport, exact: true }).click();
    await page.getByRole("button", { name: add, exact: true }).click();
    await page.getByRole("button", { name: add, exact: true }).click();
    const second = page.getByRole("textbox", { name: `${key} 2 ${name === "header" ? "name" : "key"}`, exact: true });
    await second.fill("KEPT");
    const button = page.getByRole("button", { name: remove, exact: true }).first();
    await button.focus();
    await button.press("Enter");
    const remaining = page.getByRole("textbox", { name: `${key} 1 ${name === "header" ? "name" : "key"}`, exact: true });
    await expect(remaining).toBeFocused();
    await expect(remaining).toHaveValue("KEPT");
  });

}
