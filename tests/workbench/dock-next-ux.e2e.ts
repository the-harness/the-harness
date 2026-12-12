import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const fixture = "/tests/dock-next-ux.fixture.ts";
const stage = process.env.DOCK_NEXT_STAGE ?? "after";
const out = new URL("../../temp/artifacts/dock-next-ux/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
test.setTimeout(120_000);
const call = (page: Page, method: string, arg?: string) => page.evaluate(async ({ fixture, method, arg }) => (await import(fixture))[method](arg), { fixture, method, arg });
const shot = (page: Page, name: string) => page.screenshot({ path: `${out}${name}-${stage}.png`, animations: "disabled" });
async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await call(page, "install");
  await call(page, "open", "Alpha");
  await call(page, "open", "Bravo");
}

for (const key of ["Delete", "Backspace"]) {
  test(`primary editor resists the native ${key} close shortcut`, async ({ page }) => {
    await start(page);
    const primary = page.locator(".dv-tab").filter({ has: page.locator('[data-primary-tab="true"]') });
    await primary.focus(); await primary.press(key);
    await shot(page, `primary-${key.toLowerCase()}`);
    await expect(primary).toBeVisible();
    await expect(primary).toBeFocused();
  });
}

for (const modifier of ["Alt", "Control", "Meta", "Shift"]) {
  test(`editor tab close ignores ${modifier} modified keys`, async ({ page }) => {
    await start(page);
    const alpha = page.getByRole("tab", { name: "Alpha", exact: true });
    await alpha.focus(); await alpha.press(`${modifier}+Delete`);
    await shot(page, `modified-${modifier.toLowerCase()}`);
    await expect(alpha).toBeVisible();
    await expect(alpha).toBeFocused();
  });
}

test("editor tab shortcuts ignore input composition", async ({ page }) => {
  await start(page);
  const alpha = page.getByRole("tab", { name: "Alpha", exact: true });
  await alpha.focus();
  await alpha.dispatchEvent("keydown", { key: "Delete", isComposing: true });
  await shot(page, "composing-delete");
  await expect(alpha).toBeVisible();
  await alpha.dispatchEvent("keydown", { key: "ArrowLeft", keyCode: 229 });
  await expect(alpha).toBeFocused();
});

test("modified editor navigation leaves the current tab focused", async ({ page }) => {
  await start(page);
  const alpha = page.getByRole("tab", { name: "Alpha", exact: true });
  await alpha.focus(); await alpha.press("Alt+ArrowLeft");
  await shot(page, "modified-navigation");
  await expect(alpha).toBeFocused();
});

test("inactive editor close buttons do not interrupt the tablist entry", async ({ page }) => {
  await start(page);
  const alpha = page.getByRole("tab", { name: "Alpha", exact: true });
  const bravo = page.getByRole("tab", { name: "Bravo", exact: true });
  await bravo.focus(); await bravo.press("Shift+Tab");
  await shot(page, "tab-entry");
  await expect(alpha.getByRole("button")).not.toBeFocused();
  await expect(alpha.getByRole("button", { name: "Close Alpha", exact: true })).toHaveAttribute("tabindex", "-1");
  await expect(bravo.getByRole("button", { name: "Close Bravo", exact: true })).toHaveAttribute("tabindex", "0");
  await alpha.click();
  await expect(alpha.getByRole("button")).toHaveAttribute("tabindex", "0");
  await expect(bravo.getByRole("button")).toHaveAttribute("tabindex", "-1");
});

for (const state of ["focused", "unfocused"] as const) {
  test(`${state} editor tab hover honors theme colors`, async ({ page }) => {
    await start(page);
    await page.evaluate(() => {
      const style = document.documentElement.style;
      style.setProperty("--vscode-tab-hoverBackground", "#123456");
      style.setProperty("--vscode-tab-hoverForeground", "#fedcba");
      style.setProperty("--vscode-tab-hoverBorder", "#abcdef");
      style.setProperty("--vscode-tab-unfocusedHoverBackground", "#654321");
      style.setProperty("--vscode-tab-unfocusedHoverForeground", "#badcfe");
      style.setProperty("--vscode-tab-unfocusedHoverBorder", "#aabbcc");
    });
    if (state === "unfocused") {
      await call(page, "open", "Charlie");
      await call(page, "move", "Bravo");
      await page.getByRole("tab", { name: "Bravo", exact: true }).click();
    }
    const alpha = page.getByRole("tab", { name: "Alpha", exact: true });
    await alpha.hover(); await shot(page, `${state}-hover`);
    await expect(alpha).toHaveCSS("background-color", state === "focused" ? "rgb(18, 52, 86)" : "rgb(101, 67, 33)");
    await expect(alpha).toHaveCSS("color", state === "focused" ? "rgb(254, 220, 186)" : "rgb(186, 220, 254)");
    await expect(alpha).toHaveCSS("box-shadow", `rgb(${state === "focused" ? "171, 205, 239" : "170, 187, 204"}) 0px -1px 0px 0px inset`);
  });
}

test("high contrast theme outlines active editor tabs", async ({ page }) => {
  await start(page);
  await page.evaluate(() => document.documentElement.style.setProperty("--vscode-contrastActiveBorder", "#ffcc00"));
  const active = page.getByRole("tab", { name: "Bravo", exact: true });
  await page.mouse.move(1, 1); await shot(page, "contrast-active");
  await expect(active).toHaveCSS("outline-color", "rgb(255, 204, 0)");
  await expect(active).toHaveCSS("outline-style", "solid");
});

test("editor title action overflow preserves the tab strip and reachable actions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await start(page); await call(page, "actions");
  const header = page.locator(".dv-tabs-and-actions-container").first();
  const strip = header.locator(".dv-tabs-container");
  const toolbar = page.getByRole("toolbar", { name: "Bravo actions", exact: true });
  await shot(page, "editor-action-overflow");
  expect((await strip.boundingBox())!.width).toBeGreaterThan(90);
  const bounds = (await toolbar.boundingBox())!;
  const headerBounds = (await header.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(headerBounds.y);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(headerBounds.y + headerBounds.height);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await toolbar.getByRole("button", { name: "Editor action 1", exact: true }).focus();
  await page.keyboard.press("End");
  await expect(toolbar.getByRole("button", { name: "Editor action 16", exact: true })).toBeInViewport({ ratio: 1 });
});

test("bottom panel tabs have an accessible list name", async ({ page }) => {
  await start(page); await call(page, "panels");
  await shot(page, "panel-list-name");
  await expect(page.locator('[data-workbench-part="below"] [role="tablist"]')).toHaveAccessibleName("Panel views");
});

test("bottom panel honors its background and tab title theme", async ({ page }) => {
  await start(page); await call(page, "panels");
  await page.evaluate(() => {
    const style = document.documentElement.style;
    style.setProperty("--vscode-panel-background", "#123456");
    style.setProperty("--vscode-panelTitle-activeForeground", "#fedcba");
    style.setProperty("--vscode-panelTitle-inactiveForeground", "#badcfe");
    style.setProperty("--vscode-panelTitle-activeBorder", "#ffcc00");
  });
  const panel = page.locator('[data-workbench-part="below"]');
  const selected = panel.getByRole("tab", { name: "Audit panel 1", exact: true });
  const inactive = panel.getByRole("tab", { name: "Audit panel 2", exact: true });
  await page.mouse.move(1, 1); await shot(page, "panel-theme");
  await expect(panel).toHaveCSS("background-color", "rgb(18, 52, 86)");
  await expect(selected).toHaveCSS("color", "rgb(254, 220, 186)");
  await expect(inactive).toHaveCSS("color", "rgb(186, 220, 254)");
  expect(await selected.evaluate((element) => getComputedStyle(element, "::after").backgroundColor)).toBe("rgb(255, 204, 0)");
  await inactive.hover();
  await expect(inactive).toHaveCSS("color", "rgb(254, 220, 186)");
});

test("touch editor close controls provide a larger hit target", async ({ browser, page: authenticated, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: await authenticated.context().storageState(), viewport: { width: 390, height: 720 }, hasTouch: true });
  const page = await context.newPage();
  await start(page);
  const close = page.getByRole("button", { name: "Close Bravo", exact: true });
  await shot(page, "touch-close-target");
  const bounds = (await close.boundingBox())!;
  expect(bounds.width).toBeGreaterThanOrEqual(28);
  expect(bounds.height).toBeGreaterThanOrEqual(28);
  await context.close();
});
