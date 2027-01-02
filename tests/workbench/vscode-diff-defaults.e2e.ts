import { expect, test } from "./fixtures.ts";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";

test("official language defaults reveal whitespace changes in production diff editors", async ({ page }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
    process.env.HARNESS_VSCODE_BUILTINS_DIR ??
    "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
  test.skip(!existsSync(join(builtins, "clojure/package.json")), "Requires official content extensions");
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "diff-defaults-"));
  try {
    const extensions = join(root, "extensions");
    mkdirSync(extensions);
    for (const name of ["clojure", "coffeescript", "fsharp", "markdown-basics", "prompt-basics", "pug", "python", "yaml"])
      cpSync(join(builtins, name), join(extensions, name), { recursive: true });
    const audit = join(extensions, "audit-diff");
    mkdirSync(audit);
    writeFileSync(join(audit, "package.json"), JSON.stringify({
      name: "audit-diff", publisher: "audit", version: "1.0.0", engines: { vscode: "*" },
      main: "./extension.cjs", activationEvents: ["*"],
      contributes: { commands: [{ command: "audit.diff", title: "Compare audit files" }] },
    }));
    writeFileSync(join(audit, "extension.cjs"), `const vscode = require('vscode');
  exports.activate = context => {
    const describe = editor => editor && ({ path: editor.document.fileName, selected: editor.document.getText(editor.selection) });
    const events = { active: [], visible: [], selection: [] };
    let diffEditor;
    let fileEditor;
    let staleEditor;
    context.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor(editor => events.active.push(describe(editor))),
      vscode.window.onDidChangeVisibleTextEditors(editors => events.visible.push(editors.length)),
      vscode.window.onDidChangeTextEditorSelection(event => events.selection.push(describe(event.textEditor))),
      vscode.commands.registerCommand('audit.diff', (original, modified) => vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(original), vscode.Uri.file(modified), 'Whitespace comparison')),
      vscode.commands.registerCommand('audit.showFile', async path => {
        diffEditor = vscode.window.activeTextEditor;
        const editor = await vscode.window.showTextDocument(vscode.Uri.file(path), { selection: new vscode.Range(0, 2, 0, 6) });
        fileEditor = editor;
        return describe(editor);
      }),
      vscode.commands.registerCommand('audit.selectFile', () => {
        vscode.window.activeTextEditor.selection = new vscode.Selection(0, 3, 0, 6);
      }),
      vscode.commands.registerCommand('audit.selectDiff', () => {
        diffEditor.selection = new vscode.Selection(0, 0, 0, 2);
      }),
      vscode.commands.registerCommand('audit.editClosedFile', () => fileEditor.edit(edit => edit.insert(new vscode.Position(0, 0), 'must not reach diff'))),
      vscode.commands.registerCommand('audit.renameFile', async (original, renamed) => {
        staleEditor = vscode.window.activeTextEditor;
        const edit = new vscode.WorkspaceEdit();
        edit.renameFile(vscode.Uri.file(original), vscode.Uri.file(renamed));
        if (!await vscode.workspace.applyEdit(edit)) throw new Error('Rename was not applied');
      }),
      vscode.commands.registerCommand('audit.staleFile', () => ({ closed: staleEditor.document.isClosed, path: staleEditor.document.fileName, version: staleEditor.document.version, currentVersion: vscode.window.activeTextEditor.document.version })),
      vscode.commands.registerCommand('audit.editStaleFile', () => staleEditor.edit(edit => edit.insert(new vscode.Position(0, 0), 'stale'))),
      vscode.commands.registerCommand('audit.selectStaleFile', () => { staleEditor.selection = new vscode.Selection(0, 0, 0, 1); }),
      vscode.commands.registerCommand('audit.editors', () => ({
        active: describe(vscode.window.activeTextEditor), visible: vscode.window.visibleTextEditors.map(describe),
        distinct: new Set(vscode.window.visibleTextEditors).size, events
      }))
    );
  };
  `);
    const original = join(root, "original.txt");
    writeFileSync(original, "item\n");
    const errors = await captureBrowserErrors(page);
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ extensions, root }) =>
      (await import("/tests/vscode-diff-defaults.fixture.ts")).load(extensions, root), { extensions, root });
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-diff-defaults.fixture.ts")).ready()), { timeout: 30_000 }).toBe(true);
    const snapshot = (path: string) => page.evaluate(async path =>
      (await import("/tests/vscode-diff-defaults.fixture.ts")).snapshot(path), path);
    const report: Record<string, unknown> = {};
    for (const [name, language] of [
      ["sample.clj", "clojure"], ["sample.coffee", "coffeescript"], ["sample.fs", "fsharp"],
      ["sample.md", "markdown"], ["sample.prompt.md", "prompt"],
      ["sample.instructions.md", "instructions"], ["sample.agent.md", "chatagent"],
      ["SKILL.md", "skill"], ["sample.pug", "jade"], ["sample.py", "python"], ["sample.yaml", "yaml"],
      ["sample.txt", "plaintext"],
    ]) {
      const modified = join(root, name!);
      writeFileSync(modified, "  item\n");
      await page.evaluate(async ({ original, modified }) =>
        (await import("/tests/vscode-diff-defaults.fixture.ts")).open(original, modified), { original, modified });
      await expect(page.locator(".monaco-diff-editor")).toBeVisible();
      await expect.poll(() => snapshot(modified)).toMatchObject({ language, text: "  item\n" });
      await expect.poll(async () => (await snapshot(modified)).changes?.length).toBe(language === "plaintext" ? 0 : 1);
      await expect(page.locator(".original-in-monaco-diff-editor")).toBeVisible();
      await expect(page.locator(".modified-in-monaco-diff-editor")).toBeVisible();
      report[language!] = await snapshot(modified);
      await page.screenshot({ path: join(root, `${language}-diff.png`) });
      if (language === "python") {
        await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).override("python", true));
        await expect.poll(async () => (await snapshot(modified)).changes?.length).toBe(0);
        report.pythonOverride = await snapshot(modified);
        await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).override("python"));
        await expect.poll(async () => (await snapshot(modified)).changes?.length).toBe(1);
        const input = page.locator(".modified-in-monaco-diff-editor").getByRole("textbox");
        await input.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
        await input.pressSequentially("changed");
        await expect.poll(() => snapshot(modified)).toMatchObject({ dirty: true, text: "  item\nchanged", tab: "● Whitespace comparison" });
        await page.screenshot({ path: join(root, "python-diff.png") });
        page.once("dialog", dialog => dialog.dismiss());
        expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).close())).toBe(false);
        await input.press("ControlOrMeta+s");
        await expect.poll(() => readFileSync(modified, "utf8")).toBe("  item\nchanged");
        await expect.poll(() => snapshot(modified)).toMatchObject({ dirty: false, tab: "Whitespace comparison" });
        report.saved = { editor: await snapshot(modified), disk: readFileSync(modified, "utf8") };
        expect(await page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).openFile(path), modified))
          .toEqual({ path: modified, selected: "item" });
        await expect(page.locator(".file-editor-monaco")).toBeVisible();
        const views = () => page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).views(path), modified);
        const worker = () => page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).workerEditors());
        await expect.poll(views).toMatchObject({
          file: { visible: true, focused: true, selected: "item" },
          diff: { visible: false, selected: "" },
          active: { path: modified, selected: "item" },
          visible: [{ path: modified }, { path: modified }],
        });
        await expect.poll(worker).toMatchObject({ active: { path: modified, selected: "item" }, visible: [{ path: modified, selected: "" }, { path: modified, selected: "item" }], distinct: 2 });
        await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).selectFile());
        await expect.poll(views).toMatchObject({ file: { selected: "tem" }, diff: { selected: "" } });
        await expect.poll(worker).toMatchObject({ active: { path: modified, selected: "tem" } });
        await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).selectDiff());
        await expect.poll(views).toMatchObject({ file: { selected: "tem" }, diff: { selected: "  " } });
        await expect.poll(worker).toMatchObject({ active: { path: modified, selected: "tem" }, visible: [{ path: modified, selected: "  " }, { path: modified, selected: "tem" }], distinct: 2 });
        report.fileView = { ui: await views(), worker: await worker() };
        await page.screenshot({ path: join(root, "file-view.png") });
        expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).closeFile())).toBe(true);
        await expect.poll(() => snapshot(modified)).toMatchObject({ documents: [original, modified], models: 2 });
        await expect.poll(views).toMatchObject({
          diff: { visible: true, focused: true, selected: "  " },
          active: { path: modified, selected: "  " },
          visible: [{ path: modified }],
        });
        await expect.poll(worker).toMatchObject({ active: { path: modified, selected: "  " }, visible: [{ path: modified, selected: "  " }], distinct: 1 });
        const restored = await worker() as { events: { active: unknown[]; visible: number[]; selection: unknown[] } };
        expect(restored.events.active.at(-1)).toEqual({ path: modified, selected: "  " });
        expect(restored.events.visible.at(-1)).toBe(1);
        expect(restored.events.selection).toContainEqual({ path: modified, selected: "tem" });
        report.restoredDiff = { ui: await views(), worker: restored };
        expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).editClosedFile())).toBe(false);
        await expect.poll(() => snapshot(modified)).toMatchObject({ text: "  item\nchanged", dirty: false });
        await input.pressSequentially("!");
        await expect.poll(() => snapshot(modified)).toMatchObject({ dirty: true });
        page.once("dialog", dialog => dialog.accept());
        expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).close())).toBe(true);
        expect(readFileSync(modified, "utf8")).toBe("  item\nchanged");
      }
      expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).close())).toBe(true);
      await expect(page.locator(".monaco-diff-editor")).toHaveCount(0);
      await expect.poll(() => snapshot(modified)).toMatchObject({ models: 0, documents: [] });
      // Recreate the comparison after disposal, without changing the saved sample.
      const reopenedOriginal = language === "python" ? join(root, "saved-python-original.txt") : original;
      if (language === "python") writeFileSync(reopenedOriginal, "item\nchanged");
      await page.evaluate(async ({ original, modified }) =>
        (await import("/tests/vscode-diff-defaults.fixture.ts")).open(original, modified), { original: reopenedOriginal, modified });
      await expect(page.locator(".original-in-monaco-diff-editor")).toBeVisible();
      await expect.poll(async () => (await snapshot(modified)).changes?.length).toBe(language === "plaintext" ? 0 : 1);
      report[`${language}Reopened`] = await snapshot(modified);
      expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).close())).toBe(true);
      await expect.poll(() => snapshot(modified)).toMatchObject({ models: 0, documents: [] });
    }
    const focusA = join(root, "focus-A.py");
    const focusB = join(root, "focus-B.txt");
    writeFileSync(focusA, "  item\nchanged");
    writeFileSync(focusB, "  buffer B\n");
    await page.evaluate(async ({ original, modified }) => (await import("/tests/vscode-diff-defaults.fixture.ts")).open(original, modified), { original, modified: focusA });
    await expect.poll(() => snapshot(focusA)).toMatchObject({ language: "python" });
    for (const path of [focusB, focusA])
      await page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).openFile(path), path);
    const view = (path: string) => page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).views(path), path);
    const worker = () => page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).workerEditors());
    await expect.poll(() => view(focusA)).toMatchObject({ file: { visible: true, focused: true } });
    await page.screenshot({ path: join(root, "three-views-before-close.png") });
    expect(await page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).closeFile(path), focusA)).toBe(true);
    await expect.poll(() => view(focusB)).toMatchObject({ file: { visible: true, focused: true }, active: { path: focusB } });
    await expect.poll(() => view(focusA)).toMatchObject({ diff: { visible: false }, active: { path: focusB } });
    await expect.poll(worker).toMatchObject({ active: { path: focusB }, distinct: 2 });
    report.threeViews = { a: await view(focusA), b: await view(focusB), worker: await worker() };
    await page.screenshot({ path: join(root, "three-views-after-close.png") });
    expect(await page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).closeFile(path), focusB)).toBe(true);
    await page.screenshot({ path: join(root, "three-views-restored-diff.png") });
    expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).close())).toBe(true);
    await expect.poll(() => snapshot(focusA)).toMatchObject({ models: 0, documents: [] });

    const beforeRename = join(root, "before-rename.py");
    const afterRename = join(root, "after-rename.py");
    writeFileSync(beforeRename, "  item\nchanged");
    await page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).openFile(path), beforeRename);
    const oldView = await view(beforeRename);
    await page.evaluate(async ({ original, renamed }) => (await import("/tests/vscode-diff-defaults.fixture.ts")).renameFile(original, renamed), { original: beforeRename, renamed: afterRename });
    await page.evaluate(async path => (await import("/tests/vscode-diff-defaults.fixture.ts")).openFile(path), afterRename);
    await expect.poll(() => page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).staleFile()))
      .toMatchObject({ closed: true, path: beforeRename, version: 1, currentVersion: 1 });
    await expect.poll(() => view(afterRename)).toMatchObject({ file: { id: oldView.file.id, visible: true, selected: "item" } });
    expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).editStaleFile())).toBe(false);
    await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).selectStaleFile());
    await expect.poll(() => view(afterRename)).toMatchObject({ file: { text: "  item\nchanged", selected: "item" } });
    report.renamedHandle = { view: await view(afterRename), worker: await worker() };
    await page.screenshot({ path: join(root, "renamed-handle.png") });
    if ((await snapshot(afterRename)).dirty) page.once("dialog", dialog => dialog.accept());
    expect(await page.evaluate(async () => (await import("/tests/vscode-diff-defaults.fixture.ts")).closeFile())).toBe(true);
    await expect.poll(() => snapshot(afterRename)).toMatchObject({ models: 0, documents: [] });
    report.browserErrors = await errors();
    writeFileSync(join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
    expect(report.browserErrors).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
