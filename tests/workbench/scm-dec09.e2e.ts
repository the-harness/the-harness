import { expect, test, waitForWorkbench } from "./fixtures.ts";
import { mkdirSync } from "node:fs";

const fixture = "/tests/scm-dec09.fixture.ts";
test.beforeEach(async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async path => (await import(path)).install(), fixture);
});

async function evidence(page: import("@playwright/test").Page, name: string) {
  if (!process.env.HARNESS_EVIDENCE_DIR) return;
  mkdirSync(process.env.HARNESS_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/${name}.png`, animations: "disabled" });
}

test("SCM commit shortcut rejects whitespace messages", async ({ page }) => {
  const input = page.locator(".scm-input").first();
  await input.fill("  \n  ");
  await input.press("ControlOrMeta+Enter");
  await evidence(page, "scm-empty-submit");
  await expect.poll(() => page.evaluate(async path => (await import(path)).snapshot(), fixture)).toMatchObject({ calls: [] });
});

test("SCM commit shortcut ignores legacy IME confirmation keydowns", async ({ page }) => {
  const input = page.locator(".scm-input").first();
  await input.focus();
  await input.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", code: "Enter", keyCode: 229, bubbles: true, cancelable: true,
    metaKey: navigator.platform.includes("Mac"), ctrlKey: !navigator.platform.includes("Mac"),
  })));
  await evidence(page, "scm-ime-submit");
  await expect.poll(() => page.evaluate(async path => (await import(path)).snapshot(), fixture)).toMatchObject({ calls: [] });
});

test("SCM retains the same resource focus when an earlier row disappears", async ({ page }) => {
  const tree = page.locator(".scm-provider").first().getByRole("tree");
  const row = tree.getByRole("treeitem", { name: /^beta\.ts/ });
  await tree.press("b");
  await expect(row).toHaveClass(/focused/);
  await page.evaluate(async path => (await import(path)).removeFirst(), fixture);
  await evidence(page, "scm-row-identity");
  await expect(tree).toBeFocused();
  await expect(row).toHaveClass(/focused/);
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(async path => (await import(path)).snapshot(), fixture)).toMatchObject({ calls: ["open"] });
});

test("SCM returns removed resource focus to its next row", async ({ page }) => {
  const tree = page.locator(".scm-provider").first().getByRole("tree");
  await tree.press("b");
  await expect(tree.locator(".focused")).toHaveAccessibleName(/^beta\.ts/);
  await page.evaluate(async path => (await import(path)).removeFocused(), fixture);
  await evidence(page, "scm-removed-focus");
  await expect(tree).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAccessibleName(/^gamma\.ts/);
});

test("SCM arrows include repository headers", async ({ page }) => {
  const headers = page.locator(".scm-header");
  const tree = page.locator(".scm-provider").first().getByRole("tree");
  await headers.first().focus();
  await page.keyboard.press("ArrowDown");
  await evidence(page, "scm-header-navigation");
  await expect(tree).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAttribute("aria-level", "1");
  await page.keyboard.press("End");
  await expect(tree.locator(".focused")).toHaveAccessibleName(/^gamma\.ts/);
  await page.keyboard.press("ArrowDown");
  await expect(headers.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(tree).toBeFocused();
  await expect(tree.locator(".focused")).toHaveAccessibleName(/^gamma\.ts/);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await expect(headers.first()).toBeFocused();
});

test("SCM clipboard errors are visible to the user", async ({ page }) => {
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: () => Promise.reject(new Error("Clipboard permission denied")),
  } }));
  await page.locator(".scm-provider").first().getByRole("treeitem", { level: 2 }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Path", exact: true }).click();
  await page.waitForTimeout(100);
  await evidence(page, "scm-clipboard-error");
  await expect(page.getByText("Clipboard permission denied", { exact: true })).toBeVisible();
});

test("SCM provider whitespace menus restore a usable keyboard target", async ({ page }) => {
  const provider = page.locator(".scm-provider").first();
  await provider.click({ button: "right", position: { x: 2, y: 30 } });
  await expect(page.getByRole("menu", { name: "Source Control actions", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await evidence(page, "scm-whitespace-focus");
  await expect(provider.locator(".scm-header")).toBeFocused();
});

test("SCM header click menus open below the header", async ({ page }) => {
  const header = page.locator(".scm-header").first();
  await header.click({ position: { x: 40, y: 2 } });
  const menu = page.getByRole("menu", { name: "Source Control actions", exact: true });
  await expect(menu).toBeVisible();
  await evidence(page, "scm-header-menu-anchor");
  const headerBounds = await header.boundingBox();
  const menuBounds = await menu.boundingBox();
  expect(menuBounds!.y).toBeGreaterThanOrEqual(headerBounds!.y + headerBounds!.height);
});
