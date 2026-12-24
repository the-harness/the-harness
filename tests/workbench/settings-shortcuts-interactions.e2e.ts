import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

async function capture(page: Page, name: string) {
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/${name}.png` });
}

async function openSettings(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.keyboard.press("ControlOrMeta+,");
  return page.getByRole("dialog", { name: "Settings", exact: true });
}

async function openShortcuts(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: /Keyboard Shortcuts/, exact: true }).click();
  return page.locator(".keybindings-editor:visible");
}

test("keyboard-focused shortcut edit actions remain visible on unselected rows", async ({ page }) => {
  const editor = await openShortcuts(page);
  const row = editor.getByRole("grid").locator(".keybinding-row").nth(1);
  await row.getByRole("button", { name: /Change Keybinding/ }).focus();
  await page.mouse.move(0, 0);
  await capture(page, "focused-row-action");
  await expect(row.locator(".row-actions")).toHaveCSS("opacity", "1");
});

test("arrow navigation from a shortcut action returns focus to the selected grid row", async ({ page }) => {
  const editor = await openShortcuts(page);
  const grid = editor.getByRole("grid");
  const first = grid.locator(".keybinding-row").first();
  await first.click();
  await first.getByRole("button", { name: /Change Keybinding/ }).focus();
  await page.keyboard.press("ArrowDown");
  await capture(page, "row-action-navigation");
  await expect(grid.locator(".keybinding-row").nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(grid).toBeFocused();
});

test("Record Keys can find a binding containing the double quote key", async ({ page }) => {
  const editor = await openShortcuts(page);
  const search = editor.getByRole("searchbox");
  await search.fill("@command:workbench.toggleSidebar");
  const row = editor.getByRole("grid").locator(".keybinding-row").first();
  await row.dblclick();
  const recorder = editor.getByRole("textbox", { name: "Key combination" });
  await recorder.dispatchEvent("keydown", { key: '"', shiftKey: true, bubbles: true, cancelable: true });
  await recorder.press("Enter");
  await editor.getByRole("button", { name: "Clear Keybindings Search Input" }).click();
  await editor.getByRole("button", { name: "Record Keys", exact: true }).click();
  await search.dispatchEvent("keydown", { key: '"', shiftKey: true, bubbles: true, cancelable: true });
  await capture(page, "quote-key-search");
  await expect(editor.getByRole("grid").locator(".keybinding-row")).toHaveCount(1);
  await expect(row).toContainText("workbench.toggleSidebar");
});

test("recording toolbar does not cover search text after customizing a shortcut", async ({ page }) => {
  const editor = await openShortcuts(page);
  await editor.evaluate((el) => { el.style.width = "600px"; });
  const search = editor.getByRole("searchbox");
  await search.fill("@command:workbench.toggleSidebar");
  await editor.getByRole("grid").locator(".keybinding-row").first().dblclick();
  await editor.getByRole("textbox", { name: "Key combination" }).press("F8");
  await editor.getByRole("textbox", { name: "Key combination" }).press("Enter");
  await editor.getByRole("button", { name: "Record Keys", exact: true }).click();
  await capture(page, "customized-recording-toolbar");
  expect(await search.evaluate((el) => {
    const input = el as HTMLInputElement;
    const style = getComputedStyle(input);
    const actions = input.parentElement!.querySelector(".keybindings-search-actions-container")!.getBoundingClientRect();
    return input.getBoundingClientRect().right - parseFloat(style.paddingRight) <= actions.left;
  })).toBe(true);
});

test("shortcut conflict actions announce their purpose and command", async ({ page }) => {
  const editor = await openShortcuts(page);
  const search = editor.getByRole("searchbox");
  for (const command of ["workbench.toggleSidebar", "workbench.shell.quickOpen"]) {
    await search.fill(`@command:${command}`);
    await editor.getByRole("grid").locator(".keybinding-row").first().dblclick();
    const recorder = editor.getByRole("textbox", { name: "Key combination" });
    await recorder.press("F8");
    await recorder.press("Enter");
  }
  await capture(page, "conflict-action-label");
  await expect(editor.getByRole("button", { name: /Show 1 conflicting keybinding for Quick Open/ })).toBeVisible();
});

test("Settings find shortcut selects the settings search from a setting control", async ({ page }) => {
  const dialog = await openSettings(page);
  const search = dialog.getByRole("searchbox", { name: "Search settings" });
  await search.fill("layout");
  await dialog.getByRole("button", { name: "Restore default layout", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+f");
  await capture(page, "settings-find-focus");
  await expect(search).toBeFocused();
  expect(await search.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 6]);
});

test("Settings search down arrow moves into the matching setting control", async ({ page }) => {
  const dialog = await openSettings(page);
  const search = dialog.getByRole("searchbox", { name: "Search settings" });
  await search.fill("Color theme");
  await search.press("ArrowDown");
  await capture(page, "settings-search-down");
  await expect(dialog.getByRole("combobox", { name: "Color theme", exact: true })).toBeFocused();
});

test("Settings target labels identify their own control in the dialog", async ({ page }) => {
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "stream:open" && frame.route === "stream:state-sync:gateway.catalog") {
        const data = JSON.stringify({ type: "snapshot", snapshot: { value: {
          defaultHarnessId: "local", items: [
            { harnessId: "local", name: "Local", kind: "test", status: "idle" },
            { harnessId: "second", name: "Second", kind: "test", status: "idle" },
          ],
        } } });
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data }));
      } else {
        delete frame.harnessId;
        server.send(JSON.stringify(frame));
      }
    });
  });
  let dialog = await openSettings(page);
  await expect(dialog.locator(".settings-harness-target select")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Open Settings in Editor", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const target = dialog.locator(".settings-harness-target select");
  await expect(target).toBeVisible();
  await dialog.locator(".settings-harness-target label").click();
  await capture(page, "target-label-focus");
  await expect(target).toHaveAccessibleName("Target");
  await expect(target).toBeFocused();
  const id = await target.getAttribute("id");
  expect(await page.locator(`[id="${id}"]`).count()).toBe(1);
});
