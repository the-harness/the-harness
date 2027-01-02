import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

for (const behavior of ["pending", "rejected"] as const) {
  test(`startup CodeLens remains usable when an unrelated extension activation is ${behavior}`, async ({ page }) => {
    const artifacts = join(import.meta.dirname, "../../temp/artifacts");
    mkdirSync(artifacts, { recursive: true });
    const root = mkdtempSync(join(artifacts, "startup-activation-"));
    try {
      const extensions = join(root, "extensions");
      const workspace = join(root, "workspace");
      mkdirSync(workspace);
      const path = join(workspace, "example.txt");
      writeFileSync(path, "before");
      for (const [name, source] of [
        ["a-blocker", `exports.activate = () => ${behavior === "pending" ? "new Promise(() => {})" : "Promise.reject(new Error('expected unrelated activation failure'))"};`],
        ["b-dependency", `exports.activate = async context => { await Promise.resolve(); return { id: context.extension.id }; };`],
        ["z-codelens", `
          const vscode = require('vscode');
          exports.activate = context => {
            const dependency = vscode.extensions.getExtension('startup.b-dependency');
            if (!dependency.isActive || dependency.exports.id !== 'startup.b-dependency')
              throw new Error('Declared dependency was not activated first');
            if (context.extension.id !== 'startup.z-codelens' || context.extension.extensionPath !== __dirname)
              throw new Error('Wrong extension identity');
            context.subscriptions.push(vscode.commands.registerCommand('startup.apply', async () => {
              const editor = vscode.window.activeTextEditor;
              await editor.edit(edit => edit.replace(new vscode.Range(0, 0, 0, 6), 'after'));
            }));
            context.subscriptions.push(vscode.languages.registerCodeLensProvider('*', {
              provideCodeLenses: () => [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
                title: 'Apply startup change', command: 'startup.apply'
              })]
            }));
          };
        `],
      ] as const) {
        const directory = join(extensions, name);
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, "package.json"), JSON.stringify({
          name, publisher: "startup", version: "1.0.0", engines: { vscode: "*" },
          main: "./index.cjs", activationEvents: ["onStartupFinished"],
          extensionDependencies: name === "z-codelens" ? ["startup.b-dependency"] : undefined,
        }));
        writeFileSync(join(directory, "index.cjs"), source);
      }
      await page.goto("/");
      await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
      await page.evaluate(async ({ workspace, extensions, path }) => {
        await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true);
        await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path);
      }, { workspace, extensions, path });
      const editor = page.locator(".file-editor-view .monaco-editor:visible");
      await editor.getByText("Apply startup change", { exact: true }).click();
      await expect.poll(() => page.evaluate(async () =>
        (await import("/tests/vscode-builtin-languages.fixture.ts")).editorState().text,
      )).toBe("after");
        } finally {
      rmSync(root, { recursive: true, force: true });
    }
});
}
