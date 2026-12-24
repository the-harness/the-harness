import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;
test.setTimeout(60_000);
async function shot(page: Page, name: string) {
  if (evidence) await page.screenshot({ path: `${evidence}/${name}.png` });
}

test("workspace name drafts reset when switching between equally named workspaces", async ({ page }, testInfo) => {
  await page.goto("/tests/workspace-folder-edit.fixture.html");
  const ids = await page.evaluate(async (folder) => {
    const fixture = await import("/tests/workspace-folder-edit.fixture.ts");
    const first = fixture.createWorkspace([folder]);
    const second = fixture.createWorkspace([folder]);
    fixture.selectWorkspace(first);
    return [first, second];
  }, testInfo.outputPath("workspace"));
  const name = page.getByRole("textbox", { name: "Workspace name", exact: true });
  try {
    await expect(name).toHaveValue("Workspace folder editing");
    await name.fill("");
    await page.evaluate(async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).selectWorkspace(id), ids[1]);
    await shot(page, "workspace-name-owner");
    await expect(name).toHaveValue("Workspace folder editing");
    await expect(page.getByText("A workspace name must be provided.", { exact: true })).toHaveCount(0);
  } finally {
    await page.evaluate(async (ids) => { const fixture = await import("/tests/workspace-folder-edit.fixture.ts"); ids.forEach(fixture.removeWorkspace); }, ids);
  }
});

test("workspace folder editing preserves IME Escape events", async ({ page }, testInfo) => {
  const folder = testInfo.outputPath("workspace");
  await mkdir(folder, { recursive: true });
  await page.goto("/tests/workspace-folder-edit.fixture.html");
  const id = await page.evaluate(async (folder) => (await import("/tests/workspace-folder-edit.fixture.ts")).createWorkspace([folder]), folder);
  try {
    await page.getByRole("list", { name: "Workspace folders" }).getByRole("listitem").press("F2");
    const dialog = page.getByRole("dialog", { name: "Change Workspace Folder", exact: true });
    const input = dialog.getByRole("combobox", { name: "Path", exact: true });
    await expect(input).toBeFocused();
    for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
      await input.dispatchEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, ...composition });
      await shot(page, "workspace-folder-composition");
      await expect(dialog).toBeVisible();
      await expect(input).toBeFocused();
    }
    await input.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    await page.evaluate(async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).removeWorkspace(id), id);
  }
});

test("file picker Tab leaves the list after the active option", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("picker");
  await mkdir(root, { recursive: true });
  await Promise.all(["alpha.txt", "beta.txt", "gamma.txt"].map((name) => writeFile(join(root, name), "")));
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(root), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const first = dialog.getByRole("option", { name: "alpha.txt", exact: true });
  await expect(first).toBeVisible({ timeout: 30_000 });
  await first.click();
  await first.press("Tab");
  await shot(page, "picker-list-tab");
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
});

test("file picker Path Tab focuses the highlighted file option", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("picker");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "alpha.txt"), "");
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(root), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const first = dialog.getByRole("option", { name: "alpha.txt", exact: true });
  await expect(first).toBeVisible({ timeout: 30_000 });
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await path.press("ArrowDown");
  await path.press("ArrowDown");
  await path.press("Tab");
  await shot(page, "picker-path-tab");
  await expect(first).toBeFocused();
});

test("file picker filtering reveals its first active result", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("picker");
  await mkdir(root, { recursive: true });
  await Promise.all(Array.from({ length: 70 }, (_, index) => writeFile(join(root, `item-${index.toString().padStart(2, "0")}.txt`), "")));
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(root), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const first = dialog.getByRole("option", { name: "item-00.txt", exact: true });
  await expect(first).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("listbox").evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await dialog.getByRole("combobox", { name: "Path", exact: true }).fill("item");
  await shot(page, "picker-filter-reveal");
  await expect(first).toBeInViewport({ ratio: 1 });
});

test("multi-folder picker prevents adding a stale directory while loading", async ({ page }) => {
  await page.goto("/tests/file-picker-audit.fixture.html");
  await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).openFiles("/workspace", { mode: "directory", multiple: true }));
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  await expect(dialog.getByRole("option", { name: "Folder 1", exact: true })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).holdNextListing());
  await dialog.getByRole("option", { name: "Folder 1", exact: true }).press("Enter");
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
  await shot(page, "picker-loading-add");
  await expect(dialog.getByRole("button", { name: 'Add "workspace"', exact: true })).toBeDisabled();
});

test("file picker Enter commits the typed directory before opening a matching file", async ({ page }, testInfo) => {
  const roots = [testInfo.outputPath("old"), testInfo.outputPath("new")];
  await Promise.all(roots.map(async (root) => { await mkdir(root, { recursive: true }); await writeFile(join(root, "same.txt"), ""); }));
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(root), roots[0]);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(dialog.getByRole("option", { name: "same.txt", exact: true })).toBeVisible();
  await page.clock.install();
  await path.fill(join(roots[1], "same.txt"));
  await path.press("Enter");
  await expect(dialog).toHaveCount(0);
  const result = await page.evaluate(async () => (await import("/tests/file-picker-selection-listing.fixture.ts")).selectedFiles());
  await shot(page, "picker-draft-enter");
  expect(result).toEqual([join(roots[1], "same.txt")]);
});

test("file picker breadcrumbs reveal the current directory in a deep path", async ({ page }, testInfo) => {
  const root = join(testInfo.outputPath("deep-directory"), "long-parent-folder", "another-long-parent", "current-folder");
  await mkdir(root, { recursive: true });
  await page.setViewportSize({ width: 360, height: 600 });
  await page.goto("/tests/file-picker-selection-listing.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/file-picker-selection-listing.fixture.ts")).openFiles(root), root);
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
  await shot(page, "picker-current-breadcrumb");
  await expect(dialog.getByRole("navigation", { name: "Path breadcrumbs", exact: true }).getByRole("button", { name: "current-folder", exact: true })).toBeInViewport({ ratio: 1 });
});

test("workspace folder validation exposes the invalid field and associated error", async ({ page }, testInfo) => {
  const folders = [testInfo.outputPath("first"), testInfo.outputPath("second")];
  await Promise.all(folders.map((folder) => mkdir(folder, { recursive: true })));
  await page.goto("/tests/workspace-folder-edit.fixture.html");
  const id = await page.evaluate(async (folders) => (await import("/tests/workspace-folder-edit.fixture.ts")).createWorkspace(folders), folders);
  try {
    const firstRow = page.getByRole("list", { name: "Workspace folders" }).getByRole("listitem").filter({ hasText: folders[0] });
    await firstRow.press("F2");
    const dialog = page.getByRole("dialog", { name: "Change Workspace Folder", exact: true });
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    const input = dialog.getByRole("combobox", { name: "Path", exact: true });
    await input.fill(folders[1]!);
    await dialog.getByRole("button", { name: "Select Folder", exact: true }).click();
    const error = page.getByRole("status").filter({ hasText: "This folder is already in the workspace." });
    await expect(error).toBeVisible();
    await shot(page, "workspace-folder-validation");
    expect(await page.evaluate(async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).workspaceFolders(id), id)).toEqual(folders);
  } finally {
    await page.evaluate(async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).removeWorkspace(id), id);
  }
});
