import { expect, test } from "./component-fixtures.ts";

test.setTimeout(60_000);
if (process.env.HARNESS_UX_NARROW) test.use({ viewport: { width: 360, height: 640 } });

test("workspace folder rows leave modified editing and deletion shortcuts alone", async ({ page }, testInfo) => {
  const folders = [testInfo.outputPath("first"), testInfo.outputPath("second")];
  await page.goto("/tests/mount.html?entry=/tests/workspace-folder-shortcuts.fixture.ts");
  const id = await page.evaluate(async (folders) => (await import("/tests/workspace-folder-shortcuts.fixture.ts")).createWorkspace(folders), folders);
  try {
    const row = page.getByRole("list", { name: "Workspace folders" }).getByRole("listitem").filter({ hasText: folders[0] });
    await row.focus();
    await row.press("Control+Delete");
    await expect(row).toBeVisible();
    for (const shortcut of ["Alt+Backspace", "Meta+Delete", "Shift+F2", "Control+Enter"]) await row.press(shortcut);
    await expect(row).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Change Workspace Folder", exact: true });
    await expect(dialog).toHaveCount(0);
    await row.press("F2");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "Path", exact: true })).toBeFocused();
  } finally {
    await page.evaluate(async (id) => (await import("/tests/workspace-folder-shortcuts.fixture.ts")).removeWorkspace(id), id);
  }
});
