import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "../../../tests/workbench/fixtures.ts";

const fixture = "/tests/model-provider-polish.fixture.ts";
async function open(page: Page, mode: string) {
  await page.route("**/model-provider-polish-fixture?*", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto("/model-provider-polish-fixture?token=models-polish-test");
  await page.evaluate(async ({ fixture, mode }) => (await import(fixture)).mount(mode), { fixture, mode });
}
async function act(page: Page, action: string) {
  await page.evaluate(async ({ fixture, action }) => (await import(fixture))[action](), { fixture, action });
}
async function capture(page: Page, name: string) {
  const directory = process.env.MODEL_PROVIDER_EVIDENCE;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true, animations: "disabled" });
  writeFileSync(`${directory}/${name}.aria.txt`, await page.locator("body").ariaSnapshot());
}

test("provider quick-add Escape preserves an IME composition draft", async ({ page }) => {
  await open(page, "provider");
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Model ID", exact: true });
  await input.fill("composing-model");
  await input.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true, bubbles: true });
  await capture(page, "quick-add-composition");
  await expect(input).toBeVisible();
  await expect(input).toHaveValue("composing-model");
  await input.press("Escape");
  await expect(input).toHaveCount(0);
});

test("provider favorite requests keep keyboard focus on their action", async ({ page }) => {
  await open(page, "star-pending");
  const star = page.getByRole("button", { name: "Star Fixture model", exact: true });
  await star.focus();
  await star.press("Enter");
  await expect(page.getByLabel("Star requests")).toHaveText("1");
  await capture(page, "favorite-pending-focus");
  await expect(star).toBeFocused();
  await star.press("Enter");
  await expect(page.getByLabel("Star requests")).toHaveText("1");
  await act(page, "finishFavorite");
  await expect(page.getByRole("button", { name: "Unstar Fixture model", exact: true })).toBeFocused();
});

test("provider quick-add identifies the input responsible for a duplicate error", async ({ page }) => {
  await open(page, "provider");
  await page.getByRole("button", { name: "Add model", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Model ID", exact: true });
  await input.fill("model");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await capture(page, "quick-add-invalid");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAccessibleDescription("Already in list.");
  await expect(input).toBeFocused();
});

test("model picker ignores legacy IME Enter key events", async ({ page }) => {
  await open(page, "picker");
  await page.getByRole("button", { name: "Select model", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "Search models" });
  await search.fill("Beta");
  await search.dispatchEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, bubbles: true });
  await capture(page, "picker-composition-enter");
  await expect(search).toBeVisible();
  await expect(page.getByLabel("Selected model")).toHaveText("alpha");
  await search.press("Enter");
  await expect(page.getByLabel("Selected model")).toHaveText("beta");
});

test("model picker Escape preserves input method composition", async ({ page }) => {
  await open(page, "picker");
  await page.getByRole("button", { name: "Select model", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "Search models" });
  await search.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true, bubbles: true });
  await capture(page, "picker-composition-escape");
  await expect(search).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveCount(0);
});

test("model picker reveals its selected model when the catalog refresh moves it", async ({ page }) => {
  await open(page, "picker");
  await page.getByRole("button", { name: "Select model", exact: true }).click();
  await act(page, "expandModels");
  await capture(page, "picker-refresh-selection");
  const selected = page.getByRole("treeitem", { name: "Alpha", exact: true });
  await expect(selected).toBeInViewport();
  const list = page.locator(".model-picker-list");
  expect(await selected.evaluate((element) => { const parent = element.closest(".model-picker-list")!; return element.getBoundingClientRect().bottom <= parent.getBoundingClientRect().bottom; })).toBe(true);
  await expect(list).toBeVisible();
});

test("agent preset owner changes preserve the destination composer focus", async ({ page }) => {
  await open(page, "preset");
  await page.getByRole("button", { name: "Select agent preset", exact: true }).press("Enter");
  await act(page, "switchSession");
  await expect(page.getByRole("menu", { name: "Agent presets" })).toHaveCount(0);
  await capture(page, "preset-owner-focus");
  await expect(page.getByRole("textbox", { name: "New conversation composer" })).toBeFocused();
});

test("agent preset Escape keeps the menu open during composition", async ({ page }) => {
  await open(page, "preset");
  await page.getByRole("button", { name: "Select agent preset", exact: true }).press("Enter");
  const menu = page.getByRole("menu", { name: "Agent presets", exact: true });
  await menu.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true, bubbles: true });
  await capture(page, "preset-composition-escape");
  await expect(menu).toBeVisible();
});

test("agent preset discovery reports loading until presets arrive", async ({ page }) => {
  await open(page, "preset-pending");
  await page.getByRole("button", { name: "Select agent preset", exact: true }).click();
  await capture(page, "preset-discovery-loading");
  await expect(page.getByText("Loading agent presets…", { exact: true })).toBeVisible();
  await expect(page.getByText("No agent presets available", { exact: true })).toHaveCount(0);
  await act(page, "finishPresetDiscovery");
  await expect(page.getByRole("menuitemradio", { name: "First agent", exact: true })).toBeVisible();
});

test("agent mode options expose their names and descriptions separately", async ({ page }) => {
  await open(page, "modes");
  await page.getByRole("button", { name: "Select agent mode", exact: true }).click();
  const option = page.getByRole("menuitemradio").filter({ hasText: "Code" });
  await capture(page, "mode-accessible-name");
  await expect(option).toHaveAccessibleName("Code");
  await expect(option).toHaveAccessibleDescription("Apply changes");
});

test("new ACP agent forms focus the identifier for keyboard entry", async ({ page }) => {
  await open(page, "acp-create");
  await capture(page, "acp-create-focus");
  await expect(page.getByLabel("Identifier", { exact: true })).toBeFocused();
});

test("ACP required-field validation focuses its visible error", async ({ page }) => {
  await open(page, "acp-create");
  await page.getByRole("button", { name: "Add Agent", exact: true }).click();
  await capture(page, "acp-validation-focus");
  await expect(page.getByRole("alert")).toBeFocused();
});

test("ACP remove confirmation moves focus to Keep and restores it on cancellation", async ({ page }) => {
  await open(page, "acp-edit");
  const remove = page.getByRole("button", { name: "Remove Agent", exact: true });
  await remove.press("Enter");
  await capture(page, "acp-remove-focus");
  const keep = page.getByRole("button", { name: "Keep", exact: true });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(remove).toBeFocused();
});

test("ACP server errors are focused after an asynchronous save failure", async ({ page }) => {
  await open(page, "acp-edit");
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await act(page, "errorAgent");
  await capture(page, "acp-server-error-focus");
  await expect(page.getByRole("alert")).toBeFocused();
});

test("agent mode Escape keeps the menu open during composition", async ({ page }) => {
  await open(page, "modes");
  await page.getByRole("button", { name: "Select agent mode", exact: true }).press("Enter");
  const menu = page.getByRole("menu", { name: "Agent modes", exact: true });
  await menu.dispatchEvent("keydown", { key: "Escape", code: "Escape", keyCode: 229, bubbles: true });
  await capture(page, "mode-composition-escape");
  await expect(menu).toBeVisible();
});

test("provider host refresh failures keep the last known provider visible", async ({ page }) => {
  await open(page, "hosts-refresh");
  const host = page.getByRole("region", { name: "From host" });
  await expect(host).toBeVisible();
  await act(page, "loseHosts");
  await capture(page, "host-refresh-error");
  await expect(page.getByRole("alert")).toContainText("Host providers unavailable");
  await expect(host).toBeVisible();
  await act(page, "repairHosts");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
