import { expect, test, type Page } from "./fixtures.ts";
const evidence = process.env.HARNESS_UX_EVIDENCE;
async function shot(page: Page, name: string) {
  if (evidence) await page.screenshot({ path: `${evidence}/${name}.png` });
}
async function routing(page: Page) {
  await page.goto("/tests/workspace-routing.fixture.html");
  await expect(page.getByRole("textbox", { name: "Workspace name", exact: true })).toHaveValue("Remote workspace");
}

test("remote workspace coding-agent choices use the remote connection", async ({ page }) => {
  await routing(page);
  const trigger = page.getByRole("combobox", { name: "Default coding agent", exact: true });
  await trigger.click();
  await shot(page, "workspace-remote-agents");
  await expect(page.getByRole("option", { name: "Remote coding agent", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "Local coding agent", exact: true })).toHaveCount(0);
});

test("remote workspace Add Folder uses the remote connection", async ({ page }) => {
  await routing(page);
  await page.getByRole("button", { name: "Add Folder…", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Add Folder to Workspace", exact: true });
  await shot(page, "workspace-remote-folders");
  await picker.getByRole("option", { name: "remote-folder", exact: true }).click();
  await picker.getByRole("button", { name: "Select Folder", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).state().remote[0]!.folders))
    .toEqual(["/remote-project", "/remote-project/remote-folder"]);
});

test("workspace switches retire an older coding-agent response", async ({ page }) => {
  await routing(page);
  await page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).holdLocalPresets());
  await page.getByRole("button", { name: "Select local workspace", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).state().calls.includes("presets:local"))).toBe(true);
  await page.getByRole("button", { name: "Select remote workspace", exact: true }).click();
  await page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).releaseLocalPresets());
  await shot(page, "workspace-agent-response");
  await expect(page.getByRole("combobox", { name: "Default coding agent", exact: true })).toHaveText("Remote coding agent");
});

test("duplicating a remote workspace preserves its host and configuration", async ({ page }) => {
  await routing(page);
  await page.getByRole("button", { name: "Duplicate workspace", exact: true }).click();
  await shot(page, "workspace-remote-copy");
  await expect(page.getByLabel("Workspace host", { exact: true })).toHaveText("Remote host");
  await expect(page.getByRole("textbox", { name: "Workspace name", exact: true })).toHaveValue("Remote workspace (Copy)");
  const state = await page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).state());
  expect(state.local).toHaveLength(1);
  expect(state.remote).toHaveLength(2);
  expect(state.remote[1]).toMatchObject({ folders: ["/remote-project"], defaultPresetId: "remote-agent" });
});

test("the last workspace folder exposes disabled remove actions", async ({ page }) => {
  await routing(page);
  const remove = page.getByRole("button", { name: "Remove folder /remote-project", exact: true });
  const folder = page.getByRole("list", { name: "Workspace folders", exact: true }).getByRole("listitem");
  await folder.hover();
  await shot(page, "workspace-last-folder");
  await expect(remove).toBeEnabled();
  await folder.press("Shift+F10");
  const removeMenuItem = page.getByRole("menuitem", { name: "Remove Folder", exact: true });
  await expect(removeMenuItem).not.toHaveAttribute("aria-disabled", "true");
  await removeMenuItem.click();
  await expect(page.getByText("No executors configured.", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).state().remote[0]!.folders))
    .toEqual([]);
});

test("adding a duplicate workspace folder displays feedback", async ({ page }) => {
  await routing(page);
  await page.getByRole("button", { name: "Add Folder…", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Select Folder", exact: true }).click();
  await shot(page, "workspace-duplicate-folder");
  await expect(page.getByRole("status").filter({ hasText: "This folder is already in the workspace." })).toBeVisible();
});

test("correcting a workspace folder draft clears its obsolete validation error", async ({ page }) => {
  await routing(page);
  await page.getByRole("button", { name: "Add Folder…", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Select Folder", exact: true }).click();
  const error = page.getByRole("status").filter({ hasText: "This folder is already in the workspace." });
  await expect(error).toBeVisible();
  await page.getByRole("list", { name: "Workspace folders", exact: true }).getByRole("listitem").press("F2");
  const picker = page.getByRole("dialog", { name: "Change Workspace Folder", exact: true });
  await expect(picker).toBeVisible();
  await expect(error).toHaveCount(0);
  await picker.getByRole("option", { name: "remote-folder", exact: true }).click();
  await picker.getByRole("button", { name: "Select Folder", exact: true }).click();
  await shot(page, "workspace-folder-error");
  await expect(error).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).state().remote[0]!.folders))
    .toEqual(["/remote-project/remote-folder"]);
});

test("IME Enter confirms composition without submitting a folder edit or Save As", async ({ page }) => {
  await routing(page);
  await page.evaluate(() => document.addEventListener("keydown", event => {
    if (event.key === "Enter") Object.defineProperty(event, "isComposing", { value: true });
  }, { capture: true }));
  await page.getByRole("list", { name: "Workspace folders", exact: true }).getByRole("listitem").press("F2");
  const editDialog = page.getByRole("dialog", { name: "Change Workspace Folder", exact: true });
  await expect(editDialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  const input = editDialog.getByRole("combobox", { name: "Path", exact: true });
  await input.fill("/composition-draft"); await input.press("Enter");
  await shot(page, "workspace-folder-ime");
  await expect(editDialog).toBeVisible();
  await expect(input).toBeFocused();
  await page.evaluate(async () => (await import("/tests/workspace-routing.fixture.ts")).openSave());
  const dialog = page.getByRole("dialog", { name: "Save As", exact: true });
  await dialog.getByRole("textbox", { name: "File name", exact: true }).press("Enter");
  await shot(page, "workspace-ime-enter");
  await expect(dialog).toBeVisible();
});

test("file picker keeps modified text-editing keys inside the path field", async ({ page }) => {
  await page.goto("/tests/file-picker-audit.fixture.html");
  await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).openFiles("/workspace", { mode: "file" }));
  const dialog = page.getByRole("dialog");
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await path.press("End"); await path.press("Shift+ArrowUp");
  await expect(path).not.toHaveAttribute("aria-activedescendant", /.+/);
  await path.press("End"); await path.press("Control+Backspace");
  await shot(page, "picker-path-word-delete");
  await expect(path).not.toHaveValue("/");
});

test("multi-folder Add and Remove preserve keyboard focus", async ({ page }) => {
  await page.goto("/tests/file-picker-audit.fixture.html");
  await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).openFiles("/workspace", { mode: "directory", multiple: true }));
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add Folder 1", exact: true }).press("Enter");
  await shot(page, "picker-add-focus");
  await expect(dialog.getByRole("option", { name: "Folder 1", exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "Add Folder 2", exact: true }).press("Enter");
  await dialog.getByRole("button", { name: "Remove /workspace/Folder 1", exact: true }).press("Enter");
  await shot(page, "picker-remove-focus");
  await expect(dialog.getByRole("button", { name: "Remove /workspace/Folder 2", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: 'Add "workspace"', exact: true })).toBeFocused();
});

for (const path of ["C:\\Projects\\Current", "\\\\server\\share\\Current"]) {
  test(`Windows picker breadcrumbs keep the filesystem root intact: ${path}`, async ({ page }) => {
    await page.goto("/tests/file-picker-windows.fixture.html");
    await page.evaluate(async path => (await import("/tests/file-picker-windows.fixture.ts")).open(path), path);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
    const root = path.startsWith("C:") ? "C:\\" : "\\\\server\\share\\";
    await shot(page, path.startsWith("C:") ? "picker-drive-root" : "picker-unc-root");
    await dialog.getByRole("navigation", { name: "Path breadcrumbs", exact: true }).getByRole("button", { name: root, exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await import("/tests/file-picker-windows.fixture.ts")).paths().at(-1))).toBe(root);
  });
}

test("Windows drive-root path drafts request the absolute drive root", async ({ page }) => {
  await page.goto("/tests/file-picker-windows.fixture.html");
  await page.evaluate(async () => (await import("/tests/file-picker-windows.fixture.ts")).open("C:\\Projects\\Current"));
  const path = page.getByRole("combobox", { name: "Path", exact: true });
  await path.fill("C:\\");
  await expect.poll(() => page.evaluate(async () => (await import("/tests/file-picker-windows.fixture.ts")).paths().at(-1))).toBe("C:\\");
  await shot(page, "picker-drive-draft");
});
