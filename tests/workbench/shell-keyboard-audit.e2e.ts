import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

const artifacts = new URL("../../temp/artifacts/web-ux-audit-shell/", import.meta.url).pathname;
mkdirSync(artifacts, { recursive: true });
const stage = process.env.SHELL_AUDIT_STAGE ?? "after";
async function capture(page: Page, name: string) {
  await page.screenshot({ path: `${artifacts}${name}-${stage}.png` });
}
async function start(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#app[data-v-app] .app-shell")).toBeVisible({ timeout: 90_000 });
  await page.evaluate(async () => (await import("/tests/shell-audit.fixture.ts")).showWelcome());
  await expect(page.getByText("Welcome to Harness", { exact: true })).toBeVisible();
}
test("new conversation shortcut does not mutate the session behind a modal", async ({ page }) => {
  await start(page);
  const session = () => page.evaluate(async () => (await import("/tests/shell-audit.fixture.ts")).primaryTarget());
  const before = await session();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Search settings", { exact: true })).toBeVisible();
  const close = page.getByRole("button", { name: "Close Settings", exact: true });
  await close.focus(); await page.keyboard.press("ControlOrMeta+n");
  await capture(page, "modal-new-conversation");
  expect(await session()).toEqual(before); await expect(close).toBeFocused();
});

test("Settings keeps workbench shortcuts outside its modal boundary", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const search = page.getByLabel("Search settings", { exact: true });
  await expect(search).toBeFocused();

  const sidebar = page.locator('[data-workbench-part="left"]');
  const sidebarBefore = await sidebar.getAttribute("inert");
  await search.press("ControlOrMeta+b");
  expect(await sidebar.getAttribute("inert")).toBe(sidebarBefore);

  for (const key of ["ControlOrMeta+p", "ControlOrMeta+Shift+p", "F1"]) {
    await search.press(key);
    await expect(page.getByRole("dialog", { name: "Quick Access", exact: true })).toHaveCount(0);
    await expect(search).toBeFocused();
  }
  await capture(page, "modal-shortcut-isolation");

  await search.fill("word wrap");
  await search.press("ControlOrMeta+f");
  await search.press("x");
  await expect(search).toHaveValue("x");

  await search.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+p");
  await expect(page.getByRole("combobox", { name: "Search commands", exact: true })).toBeFocused();
});

test("hiding a focused sidebar returns focus to a button-only editor", async ({ page }) => {
  await start(page);
  await page.evaluate(async () => (await import("/tests/shell-audit.fixture.ts")).openButtonEditor());
  await page.getByRole("tree", { name: "Conversations", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator('[data-workbench-part="left"]')).toHaveAttribute("inert", "");
  await capture(page, "button-editor-return-focus");
  await expect(page.getByRole("button", { name: "Editor action", exact: true })).toBeFocused();
});


test("sidebar toolbar buttons do not swallow workbench shortcuts", async ({ page }) => {
  await start(page);
  const button = page.getByRole("button", { name: "Add remote workspace", exact: true });
  await button.focus(); await page.keyboard.press("ControlOrMeta+b");
  await capture(page, "sidebar-toolbar-shortcuts");
  await expect(page.locator('[data-workbench-part="left"]')).toHaveAttribute("inert", "");
});
