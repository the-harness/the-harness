import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

async function openFolderPicker(page: Page) {
  await page.goto("/tests/explorer-expanded-refresh.fixture.html");
  await page.evaluate(async () =>
    (await import("/tests/explorer-expanded-refresh.fixture.ts")).mountFilesPicker(),
  );
  await page.locator(".files-panel").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open Folder…", exact: true }).click();
  return page.getByRole("dialog", { name: "Open Folder", exact: true });
}

test("file picker modal opens from workspace panel and browses directories", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("picker-workspace");
  const openedRoot = join(root, "nested");
  const additionalRoot = testInfo.outputPath("additional-folder", "nested");
  await Promise.all([mkdir(openedRoot, { recursive: true }), mkdir(additionalRoot, { recursive: true })]);
  await writeFile(join(additionalRoot, "notes.txt"), "Notes");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const panel = page.locator(".files-panel");
  const dialog = await openFolderPicker(page);
  const pathInput = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(pathInput).not.toHaveValue("");
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false", {
    timeout: 15_000,
  });
  await pathInput.fill(root);

  const entry = dialog.getByRole("option", { name: "picker-workspace", exact: true });
  await entry.dblclick();
  await dialog.getByRole("option", { name: "nested", exact: true }).dblclick();

  await expect(
    dialog
      .getByRole("navigation", { name: "Path breadcrumbs" })
      .getByText("nested", { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Open Folder", exact: true }).click();

  await expect(dialog).toHaveCount(0);
  const tree = panel.getByRole("tree", { name: "Explorer", exact: true });
  const nestedRoot = (path: string) =>
    tree.getByRole("treeitem", { name: `nested, ${path}`, exact: true });
  const opened = nestedRoot(openedRoot);
  const added = nestedRoot(additionalRoot);
  const folderMenu = page.getByRole("menu", { name: "Actions for nested", exact: true });
  const remove = folderMenu.getByRole("menuitem", {
    name: "Remove Folder from Workspace",
    exact: true,
  });
  await expect(opened).toBeVisible();
  expect((await stat(openedRoot)).isDirectory()).toBe(true);

  const addDialog = page.getByRole("dialog", { name: "Add Folder to Workspace", exact: true });
  const browseAdditional = async () => {
    await opened.click({ button: "right" });
    await expect(remove).toHaveCount(0);
    await folderMenu
      .getByRole("menuitem", { name: "Add Folder to Workspace…", exact: true })
      .click();
    await expect(addDialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await addDialog.getByRole("combobox", { name: "Path", exact: true }).fill(additionalRoot);
    await addDialog.getByRole("option", { name: "nested", exact: true }).dblclick();
    await expect(
      addDialog
        .getByRole("navigation", { name: "Path breadcrumbs" })
        .getByText("additional-folder", {
          exact: true,
        }),
    ).toBeVisible();
  };

  await browseAdditional();
  await addDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(addDialog).toHaveCount(0);
  await expect(opened).toBeVisible();
  await expect(added).toHaveCount(0);

  await browseAdditional();
  await addDialog.getByRole("button", { name: "Add Folder", exact: true }).click();
  await expect(addDialog).toHaveCount(0);
  await expect(opened.getByText(openedRoot, { exact: true })).toBeVisible();
  await expect(added.getByText(additionalRoot, { exact: true })).toBeVisible();
  const notes = tree.getByRole("treeitem", { name: /^notes\.txt\b/ });
  await expect(notes).toBeVisible();

  const collapse = panel.getByRole("button", { name: "Collapse Folders", exact: true });
  await collapse.click();
  await expect(collapse).toBeDisabled();
  await expect(notes).toHaveCount(0);

  await added.click();
  await expect(notes).toBeVisible();
  await expect(collapse).toBeEnabled();
  await added.click({ button: "right" });
  await remove.click();
  await expect(added).toHaveCount(0);
  await expect(opened).toBeVisible();
  await expect(collapse).toBeDisabled();
  await opened.click({ button: "right" });
  await expect(folderMenu).toBeVisible();
  await expect(remove).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect((await stat(additionalRoot)).isDirectory()).toBe(true);
  expect(errors).toEqual([]);
});

test("file picker context menus keep the dialog open and focus the requested action", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("context-folder");
  await mkdir(join(root, ".hidden"), { recursive: true });
  const dialog = await openFolderPicker(page);
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false", {
    timeout: 15_000,
  });
  await path.fill(root);
  const folder = dialog.getByRole("option", { name: "context-folder", exact: true });
  await folder.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "File picker actions", exact: true });
  await expect(menu.getByRole("menuitem", { name: "Open Folder", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(folder).toBeFocused();
  await folder.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Open Folder", exact: true }).click();
  await expect(dialog.getByRole("navigation", { name: "Path breadcrumbs" }).getByText("context-folder", { exact: true })).toBeVisible();
  const listing = dialog.getByRole("listbox");
  const hidden = listing.getByRole("option", { name: ".hidden", exact: true });
  await expect(hidden).toHaveCount(0);
  await listing.press("Shift+F10");
  await menu.getByRole("menuitemcheckbox", { name: "Show Hidden Files", exact: true }).click();
  await expect(hidden).toBeVisible();
  await expect(listing).toBeFocused();
  await page.keyboard.press("ControlOrMeta+l");
  await path.click({ button: "right" });
  await expect(menu).toBeHidden();
  await expect(dialog).toBeVisible();
});

test("file picker confirms a directly typed directory path without falling back to the previous path", async ({
  page,
}, testInfo) => {
  const target = testInfo.outputPath("typed-workspace", "target-dir");
  const missing = testInfo.outputPath("typed-workspace", "does-not-exist");
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "marker.txt"), "ok");

  const panel = page.locator(".files-panel");
  const dialog = await openFolderPicker(page);
  const pathInput = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(pathInput).not.toHaveValue("");
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false", {
    timeout: 15_000,
  });

  // Typing a non-existent path and confirming should show an error instead of selecting the old directory.
  await pathInput.fill(missing);
  await dialog.getByRole("button", { name: "Open Folder", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toBeVisible();

  // Typing an existing directory path and clicking confirm directly should open that exact folder.
  await pathInput.fill(target);
  await dialog.getByRole("button", { name: "Open Folder", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const tree = panel.getByRole("tree", { name: "Explorer", exact: true });
  await expect(tree.getByRole("treeitem", { name: `target-dir, ${target}`, exact: true })).toBeVisible();
  await expect(tree.getByRole("treeitem", { name: "marker.txt", exact: true })).toBeVisible();
});
