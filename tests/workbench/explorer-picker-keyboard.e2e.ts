import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;

test("file picker rows navigate and open files with the keyboard", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("keyboard-picker");
  await mkdir(root, { recursive: true });
  await Promise.all(["alpha.txt", "beta.txt"].map((name) => writeFile(join(root, name), "")));
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (directory) =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(directory), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const alpha = dialog.getByRole("option", { name: "alpha.txt", exact: true });
  const beta = dialog.getByRole("option", { name: "beta.txt", exact: true });
  await alpha.focus();
  await alpha.press("ArrowDown");
  if (evidence) await page.screenshot({ path: `${evidence}/picker-keyboard.png` });
  await expect(beta).toBeFocused();
  await beta.press("ArrowUp");
  await expect(alpha).toBeFocused();
  await alpha.press("End");
  await expect(beta).toBeFocused();
  await beta.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(async () =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).selectedFiles(),
  )).toEqual([join(root, "beta.txt")]);
});

test("workspace folder action buttons keep their own keyboard actions", async ({ page }, testInfo) => {
  const folders = [testInfo.outputPath("first"), testInfo.outputPath("second")];
  await Promise.all(folders.map((folder) => mkdir(folder, { recursive: true })));
  await page.goto("/tests/workspace-folder-edit.fixture.html");
  const id = await page.evaluate(async (folders) =>
    (await import("/tests/workspace-folder-edit.fixture.ts")).createWorkspace(folders), folders);
  try {
    const list = page.getByRole("list", { name: "Workspace folders" });
    const row = list.getByRole("listitem").filter({ hasText: folders[0] });
    await row.focus();
    const remove = row.getByRole("button", { name: `Remove folder ${folders[0]}`, exact: true });
    await remove.press("Delete");
    if (evidence) await page.screenshot({ path: `${evidence}/workspace-folder-actions.png` });
    await expect(row).toBeVisible();
    await remove.press("Enter");
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Change Workspace Folder", exact: true })).toHaveCount(0);
    await expect.poll(() => page.evaluate(async (id) =>
      (await import("/tests/workspace-folder-edit.fixture.ts")).workspaceFolders(id), id,
    )).toEqual([folders[1]]);
  } finally {
    await page.evaluate(async (id) =>
      (await import("/tests/workspace-folder-edit.fixture.ts")).removeWorkspace(id), id);
  }
});

test("file picker keeps IME composition keys inside the dialog", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("composition-picker");
  await mkdir(root, { recursive: true });
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (directory) =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(directory), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(path).toBeFocused();
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await path.dispatchEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, ...composition });
    await expect(dialog).toBeVisible();
    await expect(path).toBeFocused();
  }
  await path.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("file picker keyboard navigation continues after entering child and parent directories", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("directory-keyboard-picker");
  await mkdir(join(root, "child"), { recursive: true });
  await writeFile(join(root, "child", "result.txt"), "");
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (directory) =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(directory), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await dialog.getByRole("option", { name: "child", exact: true }).press("Enter");
  await expect(dialog.getByRole("option", { name: "result.txt", exact: true })).toBeVisible();
  await expect(path).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("option", { name: "child", exact: true })).toBeVisible();
  await expect(path).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("option", { name: "result.txt", exact: true })).toBeVisible();
  await expect(path).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(async () =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).selectedFiles(),
  )).toEqual([join(root, "child", "result.txt")]);
});

test("a single click leaves the parent row unselected and a double click opens one parent", async ({ page }, testInfo) => {
  const parentPath = testInfo.outputPath("outer", "middle");
  const childPath = join(parentPath, "inner");
  await mkdir(childPath, { recursive: true });
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const parent = dialog.getByRole("option", { name: "..", exact: true });
  const list = dialog.getByRole("listbox");
  await page.evaluate(async (directory) =>
    (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(directory), childPath);
  await expect(parent).toBeVisible();
  await parent.focus();
  await parent.click();
  await expect(list).toHaveAttribute("aria-busy", "false");
  await expect(dialog.getByRole("button", { name: "inner", exact: true })).toBeVisible();
  await expect(parent).not.toHaveClass(/\bactive\b/);
  await expect(parent).toHaveAttribute("aria-selected", "false");

  await parent.dblclick({ delay: 100 });
  await expect(list).toHaveAttribute("aria-busy", "false");
  await expect(dialog.getByRole("button", { name: "middle", exact: true })).toBeVisible();
  await expect(dialog.getByRole("option", { name: "inner", exact: true })).toBeVisible();
});
