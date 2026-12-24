import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

async function openShortcuts(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: /Keyboard Shortcuts/, exact: true }).click();
  return page.locator(".keybindings-editor:visible");
}

async function capture(page: Page, name: string) {
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/${name}.png` });
}

test("keybinding grid exposes keyboard selection to assistive technology", async ({ page }) => {
  const editor = await openShortcuts(page);
  const grid = editor.getByRole("grid");
  await grid.focus();
  await grid.press("End");
  const selected = grid.getByRole("row", { selected: true });
  await capture(page, "selection-accessibility");
  const rowId = await selected.getAttribute("id");
  expect(rowId).toBeTruthy();
  await expect(grid).toHaveAttribute("aria-activedescendant", rowId!);
});

test("Record Keys records modified Escape instead of exiting", async ({ page }) => {
  const editor = await openShortcuts(page);
  await editor.getByRole("button", { name: "Record Keys", exact: true }).click();
  await editor.getByRole("searchbox").press("Shift+Escape");
  await capture(page, "modified-escape");
  await expect(editor.getByRole("searchbox")).toHaveValue('"shift+escape"');
  await expect(editor.getByRole("button", { name: "Record Keys", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("keybinding recorders ignore composition and dead keys", async ({ page }) => {
  const editor = await openShortcuts(page);
  await editor.getByRole("grid").locator(".keybinding-row").first().dblclick();
  const recorder = editor.getByRole("textbox", { name: "Key combination" });
  for (const data of [{ key: "Process", isComposing: true }, { key: "a", keyCode: 229 }, { key: "Dead" }]) {
    await recorder.dispatchEvent("keydown", { ...data, bubbles: true, cancelable: true });
    await capture(page, "composition-recorder");
    await expect(recorder).toHaveValue("");
  }
  await recorder.press("Escape");
  await editor.getByRole("button", { name: "Record Keys", exact: true }).click();
  await editor.getByRole("searchbox").dispatchEvent("keydown", { key: "Process", isComposing: true, bubbles: true, cancelable: true });
  await expect(editor.getByRole("searchbox")).toHaveValue("");
});

