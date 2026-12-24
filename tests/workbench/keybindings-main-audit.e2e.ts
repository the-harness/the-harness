import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(120_000);
async function open(page: Page) {
  await page.route("**/keybindings-main-audit", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/keybindings-main-audit");
  await page.evaluate(() => import("/tests/ui-keybindings.fixture.ts"));
  const editor = page.locator(".keybindings-editor");
  await expect(editor).toBeVisible();
  return editor;
}
async function capture(page: Page, name: string) {
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/${name}.png` });
}

test("Enter activates the focused keybinding edit button instead of the previously selected row", async ({ page }) => {
  const editor = await open(page);
  const rows = editor.locator(".keybinding-row");
  await rows.first().click();
  const next = rows.nth(1);
  const action = next.getByRole("button", { name: /Change Keybinding/ });
  const label = (await action.getAttribute("aria-label"))!.replace("Change Keybinding for ", "");
  await action.focus();
  await page.keyboard.press("Enter");
  await capture(page, "keybindings-button-enter");
  await expect(editor.getByRole("dialog", { name: `Define keybinding for ${label}` })).toBeVisible();
});

test("keybinding grid leaves composition and handled navigation events unchanged", async ({ page }) => {
  const editor = await open(page);
  const grid = editor.getByRole("grid");
  await grid.focus();
  await grid.press("Home");
  const first = editor.locator(".keybinding-row").first();
  for (const fields of [{ isComposing: true }, { keyCode: 229 }, { handled: true }]) {
    await grid.evaluate((el, fields) => {
      const event = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true, ...fields });
      if ("handled" in fields) event.preventDefault();
      el.dispatchEvent(event);
    }, fields);
    await capture(page, "keybindings-composition-grid");
    await expect(first).toHaveAttribute("aria-selected", "true");
  }
});

test("keybindings Reset all returns focus after removing its own button", async ({ page }) => {
  const editor = await open(page);
  const search = editor.getByRole("searchbox");
  await search.fill("@command:editor.save");
  await editor.locator(".keybinding-row").dblclick();
  const recorder = editor.getByRole("textbox", { name: "Key combination" });
  await recorder.press("F8");
  await recorder.press("Enter");
  await editor.getByRole("button", { name: "Reset all", exact: true }).click();
  await capture(page, "keybindings-reset-focus");
  await expect(search).toBeFocused();
});

test("keybindings search leaves modified Down gestures in the search input", async ({ page }) => {
  const editor = await open(page);
  const search = editor.getByRole("searchbox");
  await search.fill("save");
  await search.press("Shift+ArrowDown");
  await capture(page, "keybindings-modified-down");
  await expect(search).toBeFocused();
});

test("Keyboard Shortcuts exposes its column headers inside the accessible grid", async ({ page }) => {
  const editor = await open(page);
  const grid = editor.getByRole("grid", { name: "Keyboard Shortcuts" });
  await capture(page, "keybindings-grid-headers");
  await expect(grid.getByRole("columnheader", { name: "Command", exact: true })).toBeVisible();
  await expect(grid.getByRole("columnheader", { name: "Keybinding", exact: true })).toBeVisible();
  await expect(grid.getByRole("columnheader", { name: "Source", exact: true })).toBeVisible();
});

test("keybinding grid does not execute Enter while a legacy input method is composing", async ({ page }) => {
  const editor = await open(page);
  const grid = editor.getByRole("grid");
  await grid.focus();
  await grid.press("Home");
  await grid.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
  await capture(page, "keybindings-composition-enter");
  await expect(editor.getByRole("dialog")).toHaveCount(0);
});

test("keybindings editor leaves modified find shortcuts to their own handlers", async ({ page }) => {
  const editor = await open(page);
  const button = editor.getByRole("button", { name: "Sort by Precedence", exact: true });
  await button.focus();
  await button.dispatchEvent("keydown", { key: "f", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
  await capture(page, "keybindings-modified-find");
  await expect(button).toBeFocused();
});
