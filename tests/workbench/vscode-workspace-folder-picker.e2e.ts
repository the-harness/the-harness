import { expect, test } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Uri } from "../../packages/vscode-types/src/index.ts";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

test("extensions pick a current workspace folder and can keep the picker open on blur", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-workspace-folder-picker-"));
  const first = join(root, "alpha", "shared");
  const second = join(root, "beta", "shared");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "folder-picker");
  await Promise.all([first, second, extension].map((path) => mkdir(path, { recursive: true })));
  await writeFile(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "audit",
      name: "folder-picker",
      version: "1.0.0",
      main: "./index.cjs",
      activationEvents: ["onStartupFinished"],
    }),
  );
  await writeFile(join(extension, "index.cjs"), `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => subscriptions.push(
  vscode.commands.registerCommand("folderPicker.choose", async options => {
    const folder = await vscode.window.showWorkspaceFolderPick(options);
    if (!folder) return null;
    return { path: folder.uri.fsPath, typed: folder.uri instanceof vscode.Uri, name: folder.name, index: folder.index };
  })
);
`);

  const host = await createExtensionHostFixture();
  const session = "vscode-workspace-folder-picker";
  const invoke = (command: string, ...args: unknown[]) =>
    host.service.executeCommand(session, command, ...args);
  const unlisten = host.service.onMainThreadCall(async (id, method, args, request) => {
    try {
      const result = method.startsWith("window.")
        ? await page.evaluate(
            async ({ id, method, args }) =>
              (await import("/tests/vscode-workspace-folder-picker.fixture.ts")).dispatchFolderPicker(
                id, method, args,
              ),
            { id, method, args },
          )
        : undefined;
      host.service.resolveMainCall(request, result);
    } catch (error) {
      host.service.resolveMainCall(request, undefined, String(error));
    }
  });
  try {
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(async () => {
      await import("/tests/vscode-workspace-folder-picker.fixture.ts");
    });
    await host.service.scanExtensions(extensions);
    await host.service.startSession(session, [first, second], { storageRoot: join(root, "storage") });
    await host.service.activateByEvent(session, "onStartupFinished");

    const choose = (options?: { placeHolder?: string; ignoreFocusOut?: boolean }) =>
      invoke("folderPicker.choose", options);
    const dialog = page.getByRole("dialog");
    const filter = dialog.getByRole("combobox");
    const editor = page.getByRole("button", { name: "Editor control" });
    const row = (folder: string) => dialog.getByText(dirname(folder), { exact: true });

    const choice = choose({ placeHolder: "Choose a repository", ignoreFocusOut: true });
    await expect(filter).toHaveAttribute("placeholder", "Choose a repository");
    await expect(dialog.getByText("shared", { exact: true })).toHaveCount(2);
    await filter.focus();
    await editor.click();
    await expect(editor).toBeFocused();
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(dialog).toBeVisible();
    await filter.fill("beta");
    await expect(row(first)).toHaveCount(0);
    await row(second).click();
    expect(await choice).toEqual({ path: second, typed: true, name: "shared", index: 1 });

    const dismissed = choose();
    await expect(filter).toHaveAttribute("placeholder", "Select workspace folder");
    await filter.focus();
    await editor.focus();
    expect(await dismissed).toBeNull();

    const blurred = choose();
    await expect(filter).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect(await blurred).toBeNull();

    const escaped = choose({ ignoreFocusOut: true });
    await filter.press("Escape");
    expect(await escaped).toBeNull();

    const staleChoice = choose();
    await expect(row(second)).toBeVisible();
    const firstFolder = { uri: Uri.file(first).toJSON(), name: "shared", index: 0 };
    const secondFolder = { uri: Uri.file(second).toJSON(), name: "shared", index: 1 };
    await invoke("__ws.onDidChangeWorkspaceFolders", {
      added: [], removed: [secondFolder], folders: [firstFolder],
    });
    await row(second).click();
    expect(await staleChoice).toBeNull();
    await invoke("__ws.onDidChangeWorkspaceFolders", {
      added: [], removed: [firstFolder], folders: [],
    });
    expect(await choose()).toBeNull();
    await expect(dialog).toHaveCount(0);
  } finally {
    unlisten();
    await host.dispose(session);
    await rm(root, { recursive: true, force: true });
  }
});
