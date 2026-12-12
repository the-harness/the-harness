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

test("Keyboard Shortcuts find from the grid selects the existing search", async ({ page }) => {
  const editor = await openShortcuts(page);
  const search = editor.getByRole("searchbox");
  await search.fill("toggle");
  await editor.getByRole("grid").focus();
  await page.keyboard.press("ControlOrMeta+f");
  await capture(page, "02-find-selection");
  await expect(search).toBeFocused();
  expect(await search.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 6]);
});

test("Keyboard Shortcuts page navigation follows the visible row count", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  const editor = await openShortcuts(page);
  const grid = editor.getByRole("grid");
  const rows = grid.locator(".keybinding-row");
  await grid.focus();
  await grid.press("Home");
  const lastVisibleId = await grid.locator(".keybindings-table-body").evaluate((el) => {
    const bottom = el.getBoundingClientRect().bottom;
    return Array.from(el.querySelectorAll<HTMLElement>(".keybinding-row"))
      .filter((row) => row.getBoundingClientRect().bottom <= bottom + 1)
      .at(-1)?.dataset.keybindingId;
  });
  await grid.press("PageDown");
  await capture(page, "04-page-navigation");
  await expect(grid.getByRole("row", { selected: true })).toHaveAttribute("data-keybinding-id", lastVisibleId!);
  await grid.press("PageUp");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
});

test("Keyboard Shortcuts stays inside a short workbench viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 360 });
  const editor = await openShortcuts(page);
  const grid = editor.getByRole("grid");
  await grid.focus();
  await grid.press("End");
  await expect.poll(async () => {
    const box = (await grid.boundingBox())!;
    return box.y + box.height;
  }).toBeLessThanOrEqual(360);
  await capture(page, "05-short-viewport");
  const selected = (await grid.getByRole("row", { selected: true }).boundingBox())!;
  const bounds = (await grid.boundingBox())!;
  expect(selected.y + selected.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
});

test("narrow Keyboard Shortcuts tables scroll to readable keys and source columns", async ({ page }) => {
  const editor = await openShortcuts(page);
  await editor.evaluate((el) => { el.style.width = "340px"; });
  const body = editor.locator(".keybindings-body");
  expect(await body.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const keyCell = editor.getByRole("grid").locator(".keybinding-row").first().locator(".col-keybinding");
  expect(await keyCell.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await body.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await capture(page, "06-narrow-table");
  const source = (await editor.getByRole("columnheader", { name: "Source", exact: true }).boundingBox())!;
  const bounds = (await body.boundingBox())!;
  expect(source.x + source.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
});

test("keybinding recorder cancels when focus moves to another workbench control", async ({ page }) => {
  const editor = await openShortcuts(page);
  await editor.getByRole("grid").locator(".keybinding-row").first().dblclick();
  await editor.getByRole("textbox", { name: "Key combination" }).press("F8");
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await capture(page, "08-recorder-blur");
  await expect(editor.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("menu", { name: "Manage", exact: true })).toBeVisible();
});
