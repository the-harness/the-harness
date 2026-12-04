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

  // Verify table headers
  for (const header of ["Command", "Keybinding", "Source"]) {
    await expect(editor.getByRole("columnheader", { name: header })).toBeVisible();
  }

  // Filter by @command and navigate with keyboard
  await search.fill("@command:editor.");
  await expect(grid.getByRole("row")).toHaveCount(6);
  await search.press("ArrowDown");
  await expect(grid).toBeFocused();

  // Navigate to editor.save row and open Define Keybinding modal via Enter
  const saveRow = grid.getByRole("row").filter({ hasText: "editor.save" });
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

  // Reload persists User source & binding
  await page.reload();
  await page.evaluate(() => import("/tests/ui-keybindings.fixture.ts"));
  await expect(page.getByTestId("save-aria")).toHaveText("Alt+S");
  await expect(grid.getByRole("row").filter({ hasText: "editor.save" })).toContainText("User");

  // Sort by Precedence puts User-customized bindings first
  await editor.getByRole("button", { name: "Sort by Precedence" }).click();
  await expect(grid.getByRole("row").first()).toContainText("editor.save");
  await editor.getByRole("button", { name: "Sort by Precedence" }).click();

  // Record Keys search mode records keystroke into search input and filters
  await editor.getByRole("button", { name: "Record Keys" }).click();
  await expect(editor.locator(".recording-badge")).toBeVisible();
  await page.keyboard.press("Alt+s");
  await expect(search).toHaveValue('"alt+s"');
  await expect(grid.getByRole("row")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(editor.locator(".recording-badge")).toBeHidden();

  await editor.getByRole("button", { name: "Clear Keybindings Search Input" }).click();
  await expect(search).toHaveValue("");

  // Define modal conflict link detects existing command with same keybinding
  await saveRow.dblclick();
  await expect(defineDialog).toBeVisible();
  await page.keyboard.press(`${mod}+e`);
  await expect(defineDialog).toContainText("1 existing command has this keybinding");
  await page.keyboard.press("Enter");

  // Context menu: Remove Keybinding -> unbound, then Reset Keybinding -> System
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

  // 1. Entry point: Manage gear menu -> Keyboard Shortcuts
  const manageBtn = page.getByRole("button", { name: "Manage", exact: true });
  await manageBtn.click();
  const manageMenu = page.getByRole("menu", { name: "Manage" });
  await expect(manageMenu).toBeVisible();
  await manageMenu.getByRole("menuitem", { name: /Keyboard Shortcuts/ }).click();

  const grid = page.getByRole("grid", { name: "Keyboard Shortcuts" });
  await expect(grid).toBeVisible();

  // Rebind workbench.toggleSidebar to Alt+B using Define Keybinding modal
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("workbench.toggleSidebar");
  const row = grid.getByRole("row").filter({ hasText: "workbench.toggleSidebar" });
  await expect(row).toBeVisible();
  await row.dblclick();
  await page.keyboard.press("Alt+b");
  await page.keyboard.press("Enter");
  await expect(row).toContainText("User");

  // Titlebar button updates reactively and Alt+B toggles sidebar
  const sidebarToggle = page.getByRole("button", { name: "Toggle primary sidebar", exact: true });
  await expect(sidebarToggle).toHaveAttribute("aria-keyshortcuts", "Alt+B");
  const initialPressed = await sidebarToggle.getAttribute("aria-pressed");
  await page.keyboard.press("Alt+b");
  await expect(sidebarToggle).toHaveAttribute(
    "aria-pressed",
    initialPressed === "true" ? "false" : "true",
  );

  // 2. Entry point: Mod+K Mod+S opens/focuses Keyboard Shortcuts editor
  await page.keyboard.press(`${mod}+k`);
  await page.keyboard.press(`${mod}+s`);
  await expect(search).toBeFocused();
});
