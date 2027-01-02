import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "./component-fixtures.ts";

function folderRow(page: Page, folder: string) {
  return page
    .getByRole("list", { name: "Workspace folders" })
    .getByRole("listitem")
    .filter({ has: page.getByText(folder, { exact: true }) });
}

function workspaceFolders(page: Page, id: string) {
  return page.evaluate(
    async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).workspaceFolders(id),
    id,
  );
}

test("workspace folder edits follow the same path through changes from another tab", async ({
  page,
  context,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "workspace-folder-edit-"));
  const first = join(root, "first");
  const second = join(root, "second");
  const third = join(root, "third");
  const fourth = join(root, "fourth");
  const fifth = join(root, "fifth");
  const duplicate = join(root, "duplicate");
  const renamed = join(root, "renamed");
  const trailingFolders = [fifth];
  const duplicateFolders = [fifth, duplicate, duplicate];
  const initialFolders = [first, second, third, fourth, ...trailingFolders];
  let id: string | undefined;
  let duplicateId: string | undefined;

  try {
    await Promise.all([...new Set([...initialFolders, duplicate, renamed])].map((folder) => mkdir(folder)));
    await page.goto("/tests/mount.html?entry=/tests/workspace-folder-edit.fixture.ts");
    const workspaceId = await page.evaluate(
      async (folders) =>
        (await import("/tests/workspace-folder-edit.fixture.ts")).createWorkspace(folders),
      initialFolders,
    );
    id = workspaceId;
    const peer = await context.newPage();
    await peer.goto("/tests/mount.html?entry=/tests/workspace-folder-edit.fixture.ts");
    await expect.poll(() => workspaceFolders(peer, workspaceId)).toEqual(initialFolders);
    await peer.evaluate(
      async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).selectWorkspace(id),
      workspaceId,
    );

    const dialog = page.getByRole("dialog", { name: "Change Workspace Folder", exact: true });
    const editor = dialog.getByRole("combobox", { name: "Path", exact: true });
    const menu = page.getByRole("menu", { name: "Workspace folder actions", exact: true });
    await folderRow(page, second).press("Shift+F10");
    await expect(menu.getByRole("menuitem", { name: "Edit Folder…", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(folderRow(page, second)).toBeFocused();
    await folderRow(page, second).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Edit Folder…", exact: true }).click();
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await editor.fill(renamed);
    await folderRow(peer, first).press("Delete");
    await expect(folderRow(page, first)).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(renamed);
    await dialog.getByRole("button", { name: "Select Folder", exact: true }).click();
    await expect
      .poll(() => workspaceFolders(peer, workspaceId))
      .toEqual([renamed, third, fourth, ...trailingFolders]);

    await folderRow(page, fifth).click({ button: "right" });
    await expect(menu).toBeVisible();
    const otherId = await page.evaluate(async (root) => {
      const fixture = await import("/tests/workspace-folder-edit.fixture.ts");
      const other = fixture.createWorkspace([root]);
      fixture.selectWorkspace(other);
      return other;
    }, root);
    await expect(menu).toBeHidden();
    await page.evaluate(async ({ id, otherId }) => {
      const fixture = await import("/tests/workspace-folder-edit.fixture.ts");
      fixture.removeWorkspace(otherId);
      fixture.selectWorkspace(id);
    }, { id: workspaceId, otherId });

    await folderRow(page, third).press("F2");
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await editor.fill(first);
    await folderRow(peer, third).click({ button: "right" });
    await peer.getByRole("menuitem", { name: "Remove Folder", exact: true }).click();
    await expect
      .poll(() => workspaceFolders(page, workspaceId))
      .toEqual([renamed, fourth, ...trailingFolders]);
    await expect(dialog).toHaveCount(0);

    const selected = folderRow(page, fourth);
    await selected.focus();
    await expect(selected).toHaveClass(/\bselected\b/);
    await folderRow(peer, renamed).press("Delete");
    await expect(folderRow(page, renamed)).toHaveCount(0);
    await expect(selected).toBeFocused();
    await expect(selected).toHaveClass(/\bselected\b/);
    await page.keyboard.press("Delete");
    await expect.poll(() => workspaceFolders(peer, workspaceId)).toEqual(trailingFolders);

    const dupWorkspaceId = await page.evaluate(
      async (folders) => {
        const fixture = await import("/tests/workspace-folder-edit.fixture.ts");
        const created = await fixture.createWorkspace(folders);
        fixture.selectWorkspace(created);
        return created;
      },
      duplicateFolders,
    );
    duplicateId = dupWorkspaceId;
    await expect.poll(() => workspaceFolders(peer, dupWorkspaceId)).toEqual(duplicateFolders);
    await peer.evaluate(
      async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).selectWorkspace(id),
      dupWorkspaceId,
    );

    await folderRow(page, duplicate).first().press("F2");
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await editor.fill(second);
    const peerDialog = peer.getByRole("dialog", { name: "Change Workspace Folder", exact: true });
    const peerEditor = peerDialog.getByRole("combobox", { name: "Path", exact: true });
    await folderRow(peer, duplicate).first().press("F2");
    await expect(peerDialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await peerEditor.fill(third);
    await peerDialog.getByRole("button", { name: "Select Folder", exact: true }).click();
    await expect.poll(() => workspaceFolders(page, dupWorkspaceId)).toEqual([fifth, third, duplicate]);
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Enter");
    expect(await workspaceFolders(page, dupWorkspaceId)).toEqual([fifth, third, duplicate]);
  } finally {
    if (duplicateId !== undefined) {
      await page.evaluate(
        async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).removeWorkspace(id),
        duplicateId,
      );
    }
    if (id !== undefined) {
      await page.evaluate(
        async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).removeWorkspace(id),
        id,
      );
    }
    await rm(root, { recursive: true, force: true });
  }
});
