import { mkdirSync } from "node:fs";
import { expect, primaryActivityBar, test, waitForWorkbench, type Page } from "./fixtures.ts";

const fixture = "/tests/ux100-shell.fixture.ts";
const stage = process.env.UX100_STAGE ?? "after";
const out = new URL("../../temp/artifacts/web-ux-dec08/ux100-shell/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
test.setTimeout(120_000);
const call = (page: Page, method: string, arg?: string) => page.evaluate(async ({ fixture, method, arg }) => (await import(fixture))[method](arg), { fixture, method, arg });
const shot = (page: Page, name: string) => page.screenshot({ path: `${out}${name}-${stage}.png`, animations: "disabled" });
async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.locator(".panel-skeleton, .files-skeleton")).toHaveCount(0);
}

test("activity keyboard entry follows the view selected by a command", async ({ page }) => {
  await start(page);
  const nav = primaryActivityBar(page);
  await nav.getByRole("button", { name: "Conversations", exact: true }).focus();
  await call(page, "openView", "extensions");
  await page.getByRole("button", { name: "Toggle workspace panel", exact: true }).focus();
  await page.keyboard.press("Tab");
  await shot(page, "activity-entry");
  await expect(nav.getByRole("button", { name: "Extensions", exact: true })).toBeFocused();
});

test("secondary sidebar navigation exposes its view context menu", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "Files", exact: true }).click({ button: "right" });
  await shot(page, "secondary-context-menu");
  const hide = page.getByRole("menuitem", { name: "Hide Secondary Side Bar", exact: true });
  await expect(hide).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Files", exact: true }).focus();
  await page.keyboard.press("Shift+F10");
  await expect(hide).toBeVisible();
});

test("editor title action menus remain available", async ({ page }) => {
  await start(page); await call(page, "editors");
  await shot(page, "editor-options");
  const options = page.getByRole("button", { name: "Editor options", exact: true });
  await expect(options).toBeVisible();
  await options.click();
  await page.getByRole("menuitem", { name: "Increment editor count", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Action count 1" })).toBeVisible();
});

test("editor title controls preserve global layout shortcuts", async ({ page }) => {
  await start(page); await call(page, "editors");
  await page.getByRole("button", { name: "Run editor action", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+b");
  await shot(page, "editor-toolbar-shortcut");
  await expect(page.getByRole("button", { name: "Toggle primary sidebar", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Close Action editor", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.getByRole("button", { name: "Toggle primary sidebar", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("F1");
  await expect(page.getByRole("combobox", { name: "Search commands", exact: true })).toBeVisible();
});

test("closing an editor returns keyboard focus to remaining button content", async ({ page }) => {
  await start(page); await call(page, "editors");
  const close = page.getByRole("button", { name: "Close Action editor", exact: true });
  await close.focus(); await page.keyboard.press("Enter");
  await shot(page, "editor-close-button-focus");
  await expect(page.getByRole("button", { name: "Continue editing", exact: true })).toBeFocused();
});

test("removing a focused activity contribution preserves navigation focus", async ({ page }) => {
  await start(page); await call(page, "addRemovableView");
  await primaryActivityBar(page).getByRole("button", { name: "Temporary view", exact: true }).focus();
  await call(page, "removeView");
  await shot(page, "activity-remove-focus");
  await expect(primaryActivityBar(page).getByRole("button", { name: "Conversations", exact: true })).toBeFocused();
});

test("a programmatically selected secondary view reveals its navigation icon", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await start(page); await call(page, "addSecondaryViews");
  const selected = page.getByRole("button", { name: "Workspace view 20", exact: true });
  await expect(page.getByRole("textbox", { name: "Workspace 20 content", exact: true })).toBeVisible();
  await shot(page, "secondary-active-reveal");
  await expect(selected).toBeInViewport({ ratio: 1 });
});

test("status commands support horizontal keyboard navigation", async ({ page }) => {
  await start(page);
  await page.evaluate(async () => {
    const fixture = await import("/tests/shell-audit.fixture.ts");
    fixture.addStatus({ id: "ux100-first-status", text: "First command", command: true });
    fixture.addStatus({ id: "ux100-second-status", text: "Second command", command: true });
  });
  await page.getByRole("button", { name: "First command", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await shot(page, "status-keyboard-navigation");
  await expect(page.getByRole("button", { name: "Second command", exact: true })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(page.getByRole("button", { name: "Harness connection", exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Second command", exact: true })).toBeFocused();
  await page.locator("footer.statusbar").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("button", { name: "Second command", exact: true })).toBeFocused();
});

test("contributed spinning status icons respect reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await start(page);
  await page.evaluate(async () => (await import("/tests/shell-audit.fixture.ts")).addStatus({ id: "ux100-spin-status", text: "$(sync~spin) Syncing", command: true }));
  const icon = page.getByRole("button", { name: "Syncing", exact: true }).locator(".status-icon");
  await expect(icon).toBeVisible();
  await shot(page, "status-reduced-motion");
  await expect(icon).toHaveCSS("animation-name", "none");
});
