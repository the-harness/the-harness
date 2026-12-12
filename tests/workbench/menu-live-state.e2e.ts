import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/menu-live-state.fixture.ts";
const kinds = ["action", "context"] as const;

test.beforeEach(async ({ page }) => {
  await page.route("**/menu-live-state", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/menu-live-state");
  await page.evaluate(async (fixture) => (await import(fixture)).mount(), fixture);
});

async function open(page: Page, kind: typeof kinds[number], keyboard = false) {
  const trigger = page.getByRole("button", { name: kind === "action" ? "Live action menu" : "Context menu", exact: true });
  if (keyboard) await trigger.press(kind === "action" ? "Enter" : "Shift+F10");
  else await trigger.click(kind === "context" ? { button: "right" } : {});
  return page.getByRole("menu", { name: `Live ${kind} menu`, exact: true });
}

async function capture(page: Page, name: string) {
  const path = process.env.MENU_LIVE_CAPTURE;
  if (!path) return;
  mkdirSync(path, { recursive: true });
  await page.waitForTimeout(100);
  await page.screenshot({ path: `${path}/${name}.png` });
}

for (const kind of kinds) {
  test(`${kind} menus cancel a pressed action replaced under the same ID`, async ({ page }) => {
    const menu = await open(page, kind);
    const old = menu.getByRole("menuitem", { name: "Old action", exact: true });
    await old.hover();
    await page.mouse.down();
    await page.evaluate(async (fixture) => (await import(fixture)).replaceAction(), fixture);
    await page.mouse.up();
    await capture(page, `${kind}-pointer-replacement-cancelled`);
    await expect(page.getByLabel("Executed actions", { exact: true })).toHaveText("none");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "New action", exact: true }).click();
    await expect(page.getByLabel("Executed actions", { exact: true })).toHaveText("new");
  });

  test(`${kind} menus close a submenu when its parent is disabled live`, async ({ page }) => {
    const menu = await open(page, kind, true);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    const child = page.getByRole("menuitem", { name: "Child action", exact: true });
    await expect(child).toBeFocused();
    await page.evaluate(async (fixture) => (await import(fixture)).setSubmenuDisabled(true), fixture);
    await capture(page, `${kind}-disabled-submenu-closed`);
    await expect(child).toBeHidden();
    await expect(menu).toBeVisible();
    await expect.poll(() => menu.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "Old action", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Executed actions", { exact: true })).toHaveText("old");
  });

  test(`${kind} menus cancel delayed submenu opening across a disabled parent`, async ({ page }) => {
    await open(page, kind);
    const parent = page.getByRole("menuitem", { name: "Submenu", exact: true });
    await parent.hover();
    await page.evaluate(async (fixture) => (await import(fixture)).setSubmenuDisabled(true), fixture);
    await page.waitForTimeout(160);
    await capture(page, `${kind}-disabled-submenu-timer-cancelled`);
    await expect(page.getByRole("menu", { name: "Submenu", exact: true })).toBeHidden();
    await page.evaluate(async (fixture) => (await import(fixture)).setSubmenuDisabled(false), fixture);
    await page.mouse.move(5, 5);
    await parent.hover();
    await page.evaluate(async (fixture) => {
      const state = await import(fixture);
      await state.setSubmenuDisabled(true);
      await state.setSubmenuDisabled(false);
    }, fixture);
    await page.waitForTimeout(160);
    await expect(page.getByRole("menu", { name: "Submenu", exact: true })).toBeHidden();
  });

  test(`${kind} menus close detached submenus while keeping the root scrollable`, async ({ page }) => {
    await page.evaluate(async (fixture) => (await import(fixture)).setLong(true), fixture);
    const menu = await open(page, kind);
    await menu.getByRole("menuitem", { name: "Submenu", exact: true }).hover();
    const child = page.getByRole("menuitem", { name: "Child action", exact: true });
    await expect(child).toBeVisible();
    await page.mouse.wheel(0, 100);
    await capture(page, `${kind}-scrolled-submenu-closed`);
    await expect(child).toBeHidden();
    await expect(menu).toBeVisible();
    await expect(menu).toBeFocused();
    expect(await menu.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press("ArrowDown");
    const action = menu.getByRole("menuitem", { name: "Old action", exact: true });
    await expect(action).toBeFocused();
    await expect(action).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Executed actions", { exact: true })).toHaveText("old");
  });
}
