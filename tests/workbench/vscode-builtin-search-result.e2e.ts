import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins =
  process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("Go to Definition opens the file and position selected in an official search result", async ({
  page,
}) => {
  test.setTimeout(120_000);
  test.skip(
    !existsSync(join(builtins, "search-result/package.json")),
    "Requires the official search-result bundle",
  );
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "builtin-search-result-navigation-"));
  try {
    const extensions = join(root, "extensions");
    cpSync(join(builtins, "search-result"), join(extensions, "search-result"), { recursive: true });
    writeFileSync(join(root, "target.txt"), "first line\nneedle in target\ncontext text\n");
    writeFileSync(
      join(root, "matches.code-search"),
      "# Query: needle\n# Flags: CaseSensitive\n\n\ntarget.txt:\n  2: needle in target\n  3  context text\n\nsecond.txt:\n  4: another needle\n",
    );

    writeFileSync(join(root, "second.txt"), "one\ntwo\nthree\nanother needle\n");
    const probe = join(extensions, "probe");
    mkdirSync(probe);
    writeFileSync(join(probe, "package.json"), JSON.stringify({
      name: "search-probe",
      publisher: "audit",
      version: "1.0.0",
      main: "./index.cjs",
      activationEvents: ["onCommand:searchProbe.query"],
    }));
    writeFileSync(join(probe, "index.cjs"), `
  const v = require("vscode");
  exports.activate = ({ subscriptions }) => subscriptions.push(v.commands.registerCommand("searchProbe.query", async (path) => {
    const uri = v.Uri.file(path);
    const definition = async (line, column) =>
      (await v.commands.executeCommand("vscode.executeDefinitionProvider", uri, new v.Position(line, column)))
        .map(d => ({ path: d.targetUri.path, start: d.targetSelectionRange.start, origin: d.originSelectionRange }));
    const links = await v.commands.executeCommand("vscode.executeLinkProvider", uri);
    const symbols = await v.commands.executeCommand("vscode.executeDocumentSymbolProvider", uri);
    const completion = await v.commands.executeCommand("vscode.executeCompletionItemProvider", uri, new v.Position(1, 8));
    return {
      links: links.map(l => ({ path: l.target.path, range: l.range })),
      symbols: symbols.map(s => ({ name: s.name, range: s.range, selection: s.selectionRange })),
      flags: completion.items.map(i => i.label),
      match: await definition(5, 8), context: await definition(6, 7), second: await definition(9, 10),
      header: await definition(4, 1), blank: await definition(7, 0), directive: await definition(0, 5),
    };
  }));
  `);

    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible({
      timeout: 30_000,
    });
    await page.evaluate(async ({ root, extensions }) => {
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, extensions, true);
    }, { root, extensions });
    await page.evaluate(async (path) => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path);
    }, join(root, "matches.code-search"));
    const editor = page.locator(".file-editor-view .monaco-editor:visible");
    await expect(editor.locator(".view-lines")).toContainText("needle in target");

    const prefix = editor.locator(".view-line").nth(5).locator("[class*='vscode-compat-dec-']").first();
    await expect(prefix).toHaveCSS("font-weight", "700", { timeout: 30_000 });
    const result = await page.evaluate(async (path) => {
      const f = await import("/tests/vscode-virtual-workbench.fixture.ts");
      return f.execute(f.activeHost()!, "searchProbe.query", [path]);
    }, join(root, "matches.code-search")) as any;
    expect(result.links.map((l: any) => l.path)).toEqual([join(root, "target.txt"), join(root, "second.txt")]);
    expect(result.symbols.map((s: any) => s.name)).toEqual(["target.txt", "second.txt"]);
    expect(result.symbols[0]).toMatchObject({
      selection: { start: { line: 4, character: 0 }, end: { line: 4, character: 11 } },
      range: { start: { line: 4 }, end: { line: 5 } },
    });
    expect(result.flags).toEqual(["IgnoreExcludeSettings", "RegExp", "WordMatch"]);
    expect(result.match).toMatchObject([{ path: join(root, "target.txt"), start: { line: 1, character: 3 } }]);
    expect(result.context).toMatchObject([{ path: join(root, "target.txt"), start: { line: 2, character: 2 } }]);
    expect(result.second).toMatchObject([{ path: join(root, "second.txt"), start: { line: 3, character: 5 } }]);
    expect(result.header).toHaveLength(1);
    expect(result.blank).toEqual([]);
    expect(result.directive).toEqual([]);
    writeFileSync(join(root, "provider-results.json"), JSON.stringify(result, null, 2));
    await prefix.click();
    await page.evaluate(async () => {
      (await import("/tests/vscode-builtin-languages.fixture.ts")).position(6, 9);
    });
    await page.keyboard.press("F12");
    await expect(page.getByRole("tab", { name: /target\.txt/ })).toHaveAttribute("aria-selected", "true");
    await expect(editor.locator(".view-lines")).toContainText("first line");
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).editorState().position,
    )).toMatchObject({ lineNumber: 2, column: 4 });
    for (const [sourceLine, sourceColumn, name, targetLine, targetColumn] of [
      [7, 8, "target.txt", 3, 3],
      [10, 11, "second.txt", 4, 6],
    ] as const) {
      await page.evaluate(async (path) => {
        await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path);
      }, join(root, "matches.code-search"));
      await editor.click();
      await page.evaluate(async ({ sourceLine, sourceColumn }) => {
        (await import("/tests/vscode-builtin-languages.fixture.ts")).position(sourceLine, sourceColumn);
      }, { sourceLine, sourceColumn });
      await page.keyboard.press("F12");
      await expect(page.getByRole("tab", { name: new RegExp(name.replace(".", "\\.")) })).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => page.evaluate(async () =>
        (await import("/tests/vscode-builtin-languages.fixture.ts")).editorState().position,
      )).toMatchObject({ lineNumber: targetLine, column: targetColumn });
    }
    await page.evaluate(async (path) => {
      await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path);
    }, join(root, "matches.code-search"));
    await editor.locator(".view-line").nth(8).click({
      position: { x: 30, y: 8 }, modifiers: ["ControlOrMeta"],
    });
    await expect(page.getByRole("tab", { name: /second\.txt/ })).toHaveAttribute("aria-selected", "true");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
