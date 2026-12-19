import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("accepting a suggestion runs its extension command with the original arguments", async ({
  page,
}) => {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "completion-accept-"));
  const workspace = join(root, "workspace");
  const extension = join(root, "extensions/accept");
  const path = join(workspace, "draft.txt");
  await mkdir(workspace);
  await mkdir(extension, { recursive: true });
  await writeFile(path, "work");
  await writeFile(join(extension, "package.json"), JSON.stringify({
    name: "accept", publisher: "fixture", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(extension, "index.cjs"), `
    const vscode = require("vscode");
    const { writeFile } = require("node:fs/promises");
    const { join } = require("node:path");
    exports.activate = ({ subscriptions }) => {
      const payload = { label: "accepted" };
      payload.self = payload;
      subscriptions.push(
        vscode.commands.registerCommand("fixture.afterCompletion", argument => {
          if (argument !== payload) throw new Error("Lost the extension-owned command argument");
          return writeFile(join(vscode.workspace.workspaceFolders[0].uri.fsPath, "result.txt"), argument.label);
        }),
        vscode.languages.registerCompletionItemProvider("plaintext", {
          provideCompletionItems() {
            const item = new vscode.CompletionItem("workbenchCompletion");
            item.command = { title: "Record selection", command: "fixture.afterCompletion", arguments: [payload] };
            return [item];
          },
        }),
      );
    };
  `);
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible({ timeout: 30000 });
    await page.evaluate(async ({ workspace, extensions }) => {
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true);
    }, { workspace, extensions: join(root, "extensions") });
    await expect.poll(() =>
      page.evaluate(async () => (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost()),
    ).toBeTruthy();
    await page.evaluate(async (path) => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path);
    }, path);
    await page.locator(".file-editor-view .monaco-editor:visible").click();
    await page.keyboard.press("End");
    const suggestion = page.getByRole("option").filter({ hasText: "workbenchCompletion" });
    await expect(async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+Space");
      await expect(suggestion).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await suggestion.click();
    await expect(page.locator(".view-lines:visible")).toContainText("workbenchCompletion");
    await expect.poll(() => readFile(join(workspace, "result.txt"), "utf8").catch(() => "")).toBe("accepted");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
