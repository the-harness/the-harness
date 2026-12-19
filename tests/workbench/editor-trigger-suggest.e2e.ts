import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

test("completion acceptance requests value suggestions only in the focused current editor", async ({ page }) => {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "trigger-suggest-"));
  const workspace = join(root, "workspace");
  const extension = join(root, "extensions/portable");
  mkdirSync(workspace);
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(workspace, "completion.txt"), "pro");
  writeFileSync(join(workspace, "other.txt"), "unrelated file");
  writeFileSync(join(workspace, "source.txt"), "before source action");
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "test", name: "editor-actions", version: "1.0.0", main: "index.cjs",
    activationEvents: ["onCommand:portable.triggerSuggest", "onCommand:portable.unknownAction", "onCommand:portable.sourceAction"],
  }));
  writeFileSync(join(extension, "index.cjs"), `
    const v = require("vscode");
    exports.activate = ({ subscriptions }) => subscriptions.push(
      v.commands.registerCommand("portable.triggerSuggest", () => v.commands.executeCommand("editor.action.triggerSuggest")),
      v.commands.registerCommand("portable.unknownAction", () => v.commands.executeCommand("editor.action.unregisteredPortableAction")),
      v.commands.registerCommand("portable.sourceAction", () => v.commands.executeCommand("editor.action.sourceAction", { kind: "source.fixAll.portable", apply: "first" })),
      v.languages.registerCodeActionsProvider({ scheme: "file", pattern: "**/source.txt" }, {
        provideCodeActions(document) {
          const action = new v.CodeAction("Portable source action", v.CodeActionKind.SourceFixAll.append("portable"));
          action.edit = new v.WorkspaceEdit();
          action.edit.replace(document.uri, new v.Range(0, 0, 0, document.lineAt(0).text.length), "source action applied");
          return [action];
        },
      }, { providedCodeActionKinds: [v.CodeActionKind.SourceFixAll.append("portable")] }),
    );
  `);
  const snapshot = () => page.evaluate(async () =>
    (await import("/tests/editor-trigger-suggest.fixture.ts")).snapshot(),
  );
  const open = async (file: string) => {
    await expect(() => page.evaluate(async (path) =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path), join(workspace, file),
    )).toPass({ timeout: 15_000 });
    await expect(page.getByRole("tab", { name: file, exact: true })).toHaveAttribute("aria-selected", "true");
    await page.evaluate(async () => (await import("/tests/editor-trigger-suggest.fixture.ts")).prepare());
  };
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true),
    { workspace, extensions: join(root, "extensions") });
    await expect.poll(() => page.evaluate(async (root) =>
      (await import("/tests/editor-trigger-suggest.fixture.ts")).hostReady(root), workspace,
    )).toBe(true);
    await open("completion.txt");
    const sessionId = (await page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(),
    ))!;
    const execute = (command: string) => page.evaluate(async ({ sessionId, command }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, command, []),
    { sessionId, command });
    await page.evaluate(async () => (await import("/tests/editor-trigger-suggest.fixture.ts")).install());
    await page.keyboard.press("Control+Space");
    const suggestions = page.locator(".suggest-widget.visible");
    await expect(suggestions.getByRole("option", { name: /^property\b/ })).toBeVisible();
    await suggestions.getByRole("option", { name: /^property\b/ }).click();
    await expect.poll(snapshot).toMatchObject({ accepted: 1, text: "property: ", errors: [] });
    await expect(suggestions.getByRole("option", { name: /^red\b/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(snapshot).toMatchObject({ text: "property: red", errors: [] });

    await page.getByRole("button", { name: "Open command palette" }).click();
    await expect(page.getByRole("combobox", { name: "Search commands" })).toBeFocused();
    await expect.poll(snapshot).toMatchObject({ focused: false });
    await execute("portable.triggerSuggest");
    await expect(suggestions).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Search commands" })).toBeFocused();
    await page.keyboard.press("Escape");
    await open("other.txt");
    await execute("portable.triggerSuggest");
    await expect(suggestions).toHaveCount(0);
    await expect.poll(snapshot).toMatchObject({ focused: true, text: "unrelated file", accepted: 1, errors: [] });
    await execute("portable.sourceAction");
    await expect.poll(snapshot).toMatchObject({ text: "unrelated file" });
    await open("source.txt");
    await execute("portable.sourceAction");
    await expect.poll(snapshot).toMatchObject({ text: "source action applied" });
    await expect(execute("portable.unknownAction")).rejects.toThrow("not found");
    expect(readFileSync(join(workspace, "other.txt"), "utf8")).toBe("unrelated file");
  } finally {
    await page.evaluate(async () => (await import("/tests/editor-trigger-suggest.fixture.ts")).dispose()).catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});
