import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const mod = process.platform === "darwin" ? "Meta" : "Control";

async function openFixture(page: Page): Promise<void> {
  await page.route("**/ui-keybindings-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/ui-keybindings-fixture");
  await page.evaluate(() => import("/tests/ui-keybindings.fixture.ts"));
  await expect(page.getByTestId("settings")).toBeVisible();
}

test("modal boundaries retain local shortcuts and native keys while excluding ancestor bindings", async ({ page }) => {
  await openFixture(page);
  const dialog = page.getByTestId("dialog");
  await dialog.evaluate((element) => {
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-modal", "true");
    document.querySelector('[data-testid="outer"]')!.append(element);
  });
  await dialog.focus();

  for (const key of [`${mod}+;`, `${mod}+e`, `${mod}+k`, `${mod}+c`]) {
    await dialog.press(key);
  }
  await expect(page.getByTestId("log")).toHaveText("");
  await expect(page.getByTestId("pending-chord")).toHaveText("");
  expect(await dialog.evaluate((element, isMac) => element.dispatchEvent(new KeyboardEvent("keydown", {
    key: ";", metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true,
  })), mod === "Meta")).toBe(true);

  await dialog.press("Escape");
  await expect(page.getByTestId("log")).toHaveText("dialog:escape");
  await dialog.evaluate((element) => element.setAttribute("aria-modal", "false"));
  await dialog.press(`${mod}+;`);
  await expect(page.getByTestId("log")).toHaveText("dialog:escape,dynamic:ping");

  await dialog.evaluate((element) => {
    const native = document.createElement("dialog");
    element.before(native);
    native.append(element);
    native.showModal();
  });
  await dialog.focus();
  await dialog.press(`${mod}+;`);
  await dialog.press(`${mod}+e`);
  await dialog.press("Escape");
  await expect(page.getByTestId("log")).toHaveText("dialog:escape,dynamic:ping,dialog:escape");
});

test("shortcut recording uses readable badge colors from the current theme", async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => {
    const { style } = document.documentElement;
    style.setProperty("--accent", "#ffed9d");
    style.setProperty("--vscode-badge-background", "#ffed9d");
    style.setProperty("--vscode-badge-foreground", "#211b09");
  });
  const editor = page.getByTestId("settings");
  await editor.getByRole("button", { name: "Record Keys" }).click();
  const badge = editor.locator(".recording-badge");
  await expect(badge).toBeVisible();
  if (process.env.HARNESS_RECORD_BADGE_EVIDENCE) {
    await editor.locator(".keybindings-header").screenshot({
      path: process.env.HARNESS_RECORD_BADGE_EVIDENCE,
      animations: "disabled",
    });
  }
  await expect(badge).toHaveCSS("background-color", "rgb(255, 237, 157)");
  await expect(badge).toHaveCSS("color", "rgb(33, 27, 9)");
});

test("dispatches scoped handlers, reactive when guards, passthrough, chords, and input protection", async ({
  page,
}) => {
  await openFixture(page);

  await page.getByTestId("tab-a").focus();
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId("log")).toHaveText("save:tabA");

  await page.getByTestId("tab-b").focus();
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId("log")).toHaveText("save:tabA,save:tabB");

  await page.getByTestId("toggle-dirty").click();
  await page.getByTestId("tab-a").focus();
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId("log")).toHaveText("save:tabA,save:tabB");

  await page.getByTestId("inner").focus();
  await page.keyboard.press(`${mod}+e`);
  await expect(page.getByTestId("log")).toHaveText("save:tabA,save:tabB,outer:e");

  await page.getByTestId("toggle-dirty").click();
  await page.getByTestId("inner").focus();
  await page.keyboard.press(`${mod}+e`);
  await expect(page.getByTestId("log")).toHaveText("save:tabA,save:tabB,outer:e,inner:e");

  await page.getByTestId("outer").focus();
  await page.keyboard.press("j");
  await expect(page.getByTestId("log")).toHaveText("save:tabA,save:tabB,outer:e,inner:e,nav:next");

  await page.getByTestId("text-input").focus();
  await page.keyboard.press("j");
  await expect(page.getByTestId("log")).toHaveText("save:tabA,save:tabB,outer:e,inner:e,nav:next");

  await page.getByTestId("toggle-panel-enabled").click();
  await page.getByTestId("outer").focus();
  await page.keyboard.press("j");
  await expect(page.getByTestId("log")).toHaveText("save:tabA,save:tabB,outer:e,inner:e,nav:next");

  await page.keyboard.press(`${mod}+k`);
  await expect(page.getByTestId("pending-chord")).not.toHaveText("");
  await page.keyboard.press(`${mod}+c`);
  await expect(page.getByTestId("pending-chord")).toHaveText("");
  await expect(page.getByTestId("log")).toHaveText(
    "save:tabA,save:tabB,outer:e,inner:e,nav:next,chord:executed",
  );

  await page.getByTestId("dialog").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("log")).toHaveText(
    "save:tabA,save:tabB,outer:e,inner:e,nav:next,chord:executed,dialog:escape",
  );
  await expect(page.getByTestId("settings")).not.toContainText("Escape");

  await expect(page.getByTestId("settings")).toContainText("dynamic.ping");
  await page.keyboard.press(`${mod}+;`);
  await expect(page.getByTestId("log")).toContainText("dynamic:ping");

  await page.getByTestId("dispose-dynamic").click();
  await expect(page.getByTestId("settings")).not.toContainText("dynamic.ping");
});

test("VS Code KeybindingsEditor supports table navigation, Define modal, Record Keys, Sort by Precedence, context menu, and persistence", async ({
  page,
}) => {
  await openFixture(page);

  const editor = page.getByTestId("settings");
  const search = editor.getByRole("searchbox", { name: "Search keybindings" });
  const grid = editor.getByRole("grid", { name: "Keyboard Shortcuts" });

  for (const header of ["Command", "Keybinding", "Source"]) {
    await expect(editor.getByRole("columnheader", { name: header })).toBeVisible();
  }

  await search.fill("@command:editor.");
  await expect(grid.locator(".keybinding-row")).toHaveCount(6);
  await search.press("ArrowDown");
  await expect(grid).toBeFocused();

  const saveRow = grid.locator(".keybinding-row").filter({ hasText: "editor.save" });
  await saveRow.click();
  await expect(saveRow).toHaveAttribute("aria-selected", "true");
  await grid.press("Enter");

  const defineDialog = page.getByRole("dialog", { name: "Define keybinding for Save" });
  await expect(defineDialog).toBeVisible();
  await page.keyboard.press("Alt+s");
  await expect(defineDialog.getByRole("textbox", { name: "Key combination" })).toHaveValue("alt+s");
  await page.keyboard.press("Enter");
  await expect(defineDialog).toBeHidden();

  await expect(saveRow).toContainText("User");
  await expect(page.getByTestId("save-aria")).toHaveText("Alt+S");

  await page.reload();
  await page.evaluate(() => import("/tests/ui-keybindings.fixture.ts"));
  await expect(page.getByTestId("save-aria")).toHaveText("Alt+S");
  await expect(grid.locator(".keybinding-row").filter({ hasText: "editor.save" })).toContainText("User");

  await editor.getByRole("button", { name: "Sort by Precedence" }).click();
  await expect(grid.locator(".keybinding-row").first()).toContainText("editor.save");
  await editor.getByRole("button", { name: "Sort by Precedence" }).click();

  await editor.getByRole("button", { name: "Record Keys" }).click();
  await expect(editor.locator(".recording-badge")).toBeVisible();
  await page.keyboard.press("Alt+s");
  await expect(search).toHaveValue('"alt+s"');
  await expect(grid.locator(".keybinding-row")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(editor.locator(".recording-badge")).toBeHidden();

  await editor.getByRole("button", { name: "Clear Keybindings Search Input" }).click();
  await expect(search).toHaveValue("");

  await saveRow.dblclick();
  await expect(defineDialog).toBeVisible();
  await page.keyboard.press(`${mod}+e`);
  await expect(defineDialog).toContainText("1 existing command has this keybinding");
  await page.keyboard.press("Enter");

  await saveRow.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Keybinding actions" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Remove Keybinding" }).click();
  await expect(saveRow).toContainText("—");

  await saveRow.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Reset Keybinding" }).click();
  await expect(saveRow).toContainText("System");
  await expect(page.getByTestId("save-aria")).toHaveText(`${mod === "Meta" ? "Meta" : "Control"}+S`);
});

test("opens Keyboard Shortcuts Editor from Manage gear menu, Mod+K Mod+S chord, and Command Palette, and rebinds Toggle Primary Sidebar", async ({
  page,
}) => {
  await page.goto("/");
  await waitForWorkbench(page);

  const manageBtn = page.getByRole("button", { name: "Manage", exact: true });
  await manageBtn.click();
  const manageMenu = page.getByRole("menu", { name: "Manage" });
  await expect(manageMenu).toBeVisible();
  await manageMenu.getByRole("menuitem", { name: /Keyboard Shortcuts/ }).click();

  const dialog = page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("tab", { name: "Keyboard Shortcuts", exact: true })).toHaveCount(0);

  const grid = dialog.getByRole("grid", { name: "Keyboard Shortcuts" });
  await expect(grid).toBeVisible();

  const search = dialog.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("workbench.toggleSidebar");
  const row = grid.locator(".keybinding-row").filter({ hasText: "workbench.toggleSidebar" });
  await expect(row).toBeVisible();
  await row.dblclick();
  await page.keyboard.press("Alt+b");
  await page.keyboard.press("Enter");
  await expect(row).toContainText("User");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  const sidebarToggle = page.getByRole("button", { name: "Toggle primary sidebar", exact: true });
  await expect(sidebarToggle).toHaveAttribute("aria-keyshortcuts", "Alt+B");
  const initialPressed = await sidebarToggle.getAttribute("aria-pressed");
  await page.keyboard.press("Alt+b");
  await expect(sidebarToggle).toHaveAttribute(
    "aria-pressed",
    initialPressed === "true" ? "false" : "true",
  );

  await page.keyboard.press(`${mod}+k`);
  await page.keyboard.press(`${mod}+s`);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("searchbox", { name: "Search keybindings" })).toBeFocused();
});

const capturedShortcuts = [
  [`${mod}+p`, "mod+p"],
  [`${mod}+Shift+p`, "mod+shift+p"],
  [`${mod}+Shift+o`, "mod+shift+o"],
  ["Control+g", mod === "Meta" ? "ctrl+g" : "mod+g"],
] as const;

async function openWorkbenchKeybindings(page: Page): Promise<void> {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: /Keyboard Shortcuts/ }).click();
  await expect(page.getByRole("grid", { name: "Keyboard Shortcuts" })).toBeVisible();
}

test("Define Keybinding records global capture shortcuts and restores their normal dispatch after closing", async ({ page }) => {
  await openWorkbenchKeybindings(page);
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("workbench.toggleSidebar");
  await page.getByRole("grid", { name: "Keyboard Shortcuts" }).locator(".keybinding-row").dblclick();
  const recorder = page.getByRole("textbox", { name: "Key combination" });
  for (const [keys, spec] of capturedShortcuts) {
    await recorder.press(keys);
    await expect(recorder).toHaveValue(spec);
    await expect(recorder).toBeFocused();
    await expect(page.getByRole("dialog", { name: "Quick Access", exact: true })).toBeHidden();
    await recorder.press("Escape");
  }
  await recorder.press(`${mod}+k`);
  await recorder.press(`${mod}+s`);
  await expect(recorder).toHaveValue("mod+k mod+s");
  await recorder.press("Escape");
  await recorder.press("Escape");
  await expect(recorder).toBeHidden();
  const keybindingsDialog = page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true });
  await expect(keybindingsDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(keybindingsDialog).toBeHidden();
  await page.keyboard.press(`${mod}+p`);
  await expect(page.getByRole("dialog", { name: "Quick Access", exact: true })).toBeVisible();
});

test("Record Keys searches for global capture shortcuts and preserves their normal dispatch outside the recorder", async ({ page }) => {
  await openWorkbenchKeybindings(page);
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  for (const [keys, spec] of capturedShortcuts) {
    await page.getByRole("button", { name: "Record Keys", exact: true }).click();
    await search.press(keys);
    await expect(search).toHaveValue(`"${spec}"`);
    await expect(search).toBeFocused();
    await expect(page.getByRole("dialog", { name: "Quick Access", exact: true })).toBeHidden();
    await search.press("Escape");
  }
  await page.getByRole("button", { name: "Record Keys", exact: true }).click();
  await search.focus();
  await search.press("Escape");
  const keybindingsDialog = page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true });
  await expect(keybindingsDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(keybindingsDialog).toBeHidden();
  await page.keyboard.press(`${mod}+p`);
  const palette = page.getByRole("dialog", { name: "Quick Access", exact: true });
  await expect(palette).toBeVisible();
});

test("the table honors a rebound or disabled Change Keybinding shortcut", async ({ page }) => {
  await openFixture(page);
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  const grid = page.getByRole("grid", { name: "Keyboard Shortcuts" });
  await search.fill("@command:keybindingsEditor.change");
  await grid.locator(".keybinding-row").click();
  await grid.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Define keybinding for Change Keybinding" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await grid.locator(".keybinding-row").dblclick();
  await page.getByRole("textbox", { name: "Key combination" }).press("F6");
  await page.keyboard.press("Enter");
  await expect(grid.locator(".keybinding-row")).toContainText("F6");
  await grid.focus();
  await grid.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(grid).toBeFocused();
  await grid.press("F6");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await grid.locator(".keybinding-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove Keybinding", exact: true }).click();
  await expect(grid.locator(".keybinding-row")).toContainText("—");
  for (const key of ["Enter", "F6"]) {
    await grid.press(key);
    await expect(dialog).toBeHidden();
    await expect(grid).toBeFocused();
  }
});

test("the table honors a rebound or disabled Remove Keybinding shortcut and retains its default Backspace alias", async ({ page }) => {
  await openFixture(page);
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  const grid = page.getByRole("grid", { name: "Keyboard Shortcuts" });
  await search.fill("@command:editor.save");
  for (const key of ["Delete", "Backspace"]) {
    await grid.locator(".keybinding-row").click();
    await grid.press(key);
    await expect(grid.locator(".keybinding-row")).toContainText("—");
    await grid.locator(".keybinding-row").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Reset Keybinding", exact: true }).click();
  }
  await search.fill("@command:keybindingsEditor.remove");
  await grid.locator(".keybinding-row").dblclick();
  await page.getByRole("textbox", { name: "Key combination" }).press("F7");
  await page.keyboard.press("Enter");
  await search.fill("@command:editor.save");
  await grid.locator(".keybinding-row").click();
  for (const key of ["Delete", "Backspace"]) {
    await grid.press(key);
    await expect(grid.locator(".keybinding-row")).toContainText("System");
  }
  await grid.press("F7");
  await expect(grid.locator(".keybinding-row")).toContainText("—");
  await grid.locator(".keybinding-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reset Keybinding", exact: true }).click();
  await search.fill("@command:keybindingsEditor.remove");
  await grid.locator(".keybinding-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove Keybinding", exact: true }).click();
  await search.fill("@command:editor.save");
  await grid.locator(".keybinding-row").click();
  for (const key of ["Delete", "Backspace", "F7"]) {
    await grid.press(key);
    await expect(grid.locator(".keybinding-row")).toContainText("System");
  }
});

test("record keys search captures the find shortcut", async ({ page }) => {
  await openWorkbenchKeybindings(page);
  const editor = page.locator(".keybindings-editor");
  await editor.getByRole("button", { name: "Record Keys", exact: true }).click();
  const search = editor.getByRole("searchbox", { name: "Search keybindings" });
  await search.press(`${mod}+f`);
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/record-find.png` });
  await expect(search).toHaveValue('"mod+f"');
});

test("keybinding search fits a narrow editor while recording", async ({ page }) => {
  await openWorkbenchKeybindings(page);
  const editor = page.locator(".keybindings-editor");
  await editor.evaluate((node) => { node.style.width = "280px"; });
  await editor.getByRole("button", { name: "Record Keys", exact: true }).click();
  const search = editor.getByRole("searchbox");
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/narrow-record.png` });
  await expect.poll(() => search.evaluate((node) => node.clientWidth - parseFloat(getComputedStyle(node).paddingLeft) - parseFloat(getComputedStyle(node).paddingRight))).toBeGreaterThan(70);
});


test("first ArrowDown selects the first keyboard shortcut", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkbenchKeybindings(page);
  const grid = page.getByRole("grid", { name: "Keyboard Shortcuts" });
  await grid.focus();
  await grid.press("ArrowDown");
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/first-row.png` });
  await expect(grid.locator(".keybinding-row").first()).toHaveAttribute("aria-selected", "true");
});

test("holding a key records one chord in the define dialog", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkbenchKeybindings(page);
  const grid = page.getByRole("grid", { name: "Keyboard Shortcuts" });
  await grid.locator(".keybinding-row").first().dblclick();
  const recorder = page.getByRole("textbox", { name: "Key combination" });
  await page.keyboard.down("F8");
  await page.keyboard.down("F8");
  await page.keyboard.up("F8");
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/repeat-key.png` });
  await expect(recorder).toHaveValue("f8");
  await recorder.press("Escape");
  await recorder.press("Escape");
  await page.getByRole("button", { name: "Record Keys", exact: true }).click();
  await page.keyboard.down("F8");
  await page.keyboard.down("F8");
  await page.keyboard.up("F8");
  await expect(page.getByRole("searchbox", { name: "Search keybindings" })).toHaveValue('"f8"');
});

test("plus key remains visible after recording and saving a binding", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkbenchKeybindings(page);
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("@command:workbench.toggleSidebar");
  const row = page.getByRole("grid", { name: "Keyboard Shortcuts" }).locator(".keybinding-row");
  await row.dblclick();
  const recorder = page.getByRole("textbox", { name: "Key combination" });
  await recorder.press("+");
  await recorder.press("Enter");
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/plus-key.png` });
  await expect(row.locator("kbd")).toHaveText(["+"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true })).toBeHidden();
  const toggle = page.getByRole("button", { name: "Toggle primary sidebar", exact: true });
  const initial = await toggle.getAttribute("aria-pressed");
  await page.keyboard.press("+");
  await expect(toggle).toHaveAttribute("aria-pressed", initial === "true" ? "false" : "true");
});

test("keybinding recorder stays opaque in dark and light themes", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkbenchKeybindings(page);
  await page.getByRole("grid", { name: "Keyboard Shortcuts" }).locator(".keybinding-row").first().dblclick();
  const widget = page.getByRole("dialog", { name: /Define keybinding/ });
  for (const theme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/recorder-${theme}.png` });
    await expect.soft(widget).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
});
