import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.use({ viewport: { width: 1280, height: 850 } });

async function capture(page: Page, name: string) {
  const directory = process.env.MENU_REFOCUS_CAPTURE;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, clip: { x: 0, y: 0, width: 1280, height: 90 } });
}

test("pointer-opened title bar menu returns keyboard focus to the previous control", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const opener = page.getByRole("button", { name: "Open command palette", exact: true });
  const menu = page.getByRole("menu", { name: "Title Bar actions", exact: true });
  await opener.focus();
  await page.locator(".titlebar").click({ button: "right", position: { x: 12, y: 12 } });
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await capture(page, "titlebar");
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Search commands", exact: true })).toBeFocused();
});

test("repositioning the title bar menu keeps its original keyboard return target", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const opener = page.getByRole("button", { name: "Open command palette", exact: true });
  const titlebar = page.locator(".titlebar");
  const menu = page.getByRole("menu", { name: "Title Bar actions", exact: true });
  await opener.focus();
  await titlebar.click({ button: "right", position: { x: 12, y: 12 } });
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemcheckbox", { name: "Primary Side Bar", exact: true })).toBeFocused();
  await titlebar.click({ button: "right", position: { x: 900, y: 12 } });
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await capture(page, "reposition-focus");
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Search commands", exact: true })).toBeFocused();
});

test("pointer focus acquired by a shell region remains its menu return target", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).focus();
  const statusbar = page.getByLabel("Status Bar", { exact: true });
  const menu = page.getByRole("menu", { name: "Status Bar actions", exact: true });
  await statusbar.click({ button: "right", position: { x: 500, y: 10 } });
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(statusbar).toBeFocused();
});
