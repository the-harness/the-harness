import { expect, test } from "./fixtures.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const uri = v.Uri.parse("code-action-query:/draft.txt?rev=2");
  const nativeUri = v.Uri.parse("native-code-actions:/draft.txt");
  const input = new v.Selection(0, 8, 0, 1);
  const payload = {};
  payload.self = payload;
  const supplied = new WeakSet();
  const kinds = [];
  let resolved = 0;
  const command = title => ({ title, command: "fixture.runAction", arguments: [payload] });
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(uri.scheme, { provideTextDocumentContent: () => "alpha beta" }),
    v.workspace.registerTextDocumentContentProvider(nativeUri.scheme, { provideTextDocumentContent: () => "native text" }),
    v.languages.registerCodeActionsProvider({ scheme: uri.scheme }, {
      provideCodeActions(document, selection, context, token) {
        if (document.uri.toString() !== uri.toString() || document.getText() !== "alpha beta" ||
            !(selection instanceof v.Selection) || !selection.isReversed || selection.anchor.character !== 8 ||
            selection.active.character !== 1 || token.isCancellationRequested ||
            context.triggerKind !== v.CodeActionTriggerKind.Invoke) {
          throw new Error("Wrong CodeAction document, Selection or trigger");
        }
        kinds.push(context.only?.value ?? null);
        const preferred = new v.CodeAction("Extract", v.CodeActionKind.RefactorExtract);
        preferred.isPreferred = true;
        preferred.command = command("Original");
        supplied.add(preferred);
        const normal = new v.CodeAction("Inline", v.CodeActionKind.RefactorInline);
        const disabled = new v.CodeAction("Disabled", v.CodeActionKind.RefactorExtract);
        disabled.disabled = { reason: "Unavailable" };
        const quick = new v.CodeAction("Quick fix", v.CodeActionKind.QuickFix);
        return [normal, disabled, preferred, quick, command("Legacy")];
      },
      resolveCodeAction(action) {
        if (!supplied.has(action)) throw new Error("CodeAction identity or resolve order was lost");
        resolved++;
        const edit = new v.WorkspaceEdit();
        const target = v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, "extracted.txt");
        edit.createFile(target, { contents: new Uint8Array([0, 253]) });
        edit.replace(target, new v.Range(0, 0, 0, 0), "extracted");
        edit.set(uri, [v.SnippetTextEdit.insert(new v.Position(0, 1), new v.SnippetString("new($1)"))]);
        action.edit = edit;
      },
    }, { providedCodeActionKinds: [v.CodeActionKind.Refactor, v.CodeActionKind.QuickFix] }),
    v.commands.registerCommand("fixture.runAction", (arg) => arg === payload),
    v.commands.registerCommand("fixture.queryActions", async () => {
      const execute = (...args) => v.commands.executeCommand("vscode.executeCodeActionProvider", ...args);
      const pending = await execute(uri, input, "refactor", 0);
      const actions = await execute(uri, input, "refactor", 1);
      const all = await execute(uri, input);
      const [native] = await execute(nativeUri, new v.Range(0, 0, 0, 3), "source");
      const [selected] = actions;
      const legacy = all.find(item => item.title === "Legacy");
      const [create, text, snippet] = selected.edit._allEntries();
      const [nativeSnippet, nativeRename] = native.edit._allEntries();
      const run = item => v.commands.executeCommand(item.command, ...item.arguments);
      return {
        pending: pending.map(action => [action.title, action.edit === undefined]),
        actions: actions.map(action => action.title),
        all: all.map(action => action.title),
        typed: selected instanceof v.CodeAction && selected.kind instanceof v.CodeActionKind &&
          selected.edit instanceof v.WorkspaceEdit && text.edit instanceof v.TextEdit &&
          snippet.edit instanceof v.SnippetTextEdit && !(legacy instanceof v.CodeAction),
        edits: [create.type, Array.from(create.options.contents), text.edit.newText, snippet.edit.snippet.value],
        command: await run(selected.command),
        legacy: await run(legacy),
        native: [native.title, native.kind.value, nativeSnippet.uri.toString(),
          nativeSnippet.edit instanceof v.SnippetTextEdit && nativeSnippet.edit.snippet.value,
          nativeRename.uri.path, nativeRename.target.path],
        resolved,
        kinds,
      };
    }),
  );
};
`;

test("queries filtered CodeActions and returns their mixed edits and original commands", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-code-action-query-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "actions");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    publisher: "fixture", name: "actions", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(directory, "index.cjs"), extension);

  const session = "code-action-query";
  const module = "/tests/vscode-provider-commands.fixture.ts";
  const registered = Promise.withResolvers<void>();
  let released = 0;
  const { host, dispose, errors } = await createBuiltinLanguageHost(root, async (id, method, args) => {
    if (!method.startsWith("languages.")) return { handled: false };
    try {
      const result = await page.evaluate(({ module, id, method, args }) =>
        import(module).then((fixture) => fixture.dispatchProviderCommand(id, method, args)),
        { module, id, method, args },
      );
      return { handled: true, result };
    } finally {
      if (method === "languages.registerProvider") registered.resolve();
    }
  });
  try {
    await page.exposeFunction("invokeActionProvider",
      async (id: string, command: string, args: unknown[]) => {
        const value = await host.executeCommand(id, command, ...args);
        if (command.startsWith("__lang.releaseCodeAction.")) released++;
        return value;
      });
    await page.goto("/tests/vscode-empty.fixture.html");
    const snapshot: TextDocumentSnapshot = {
      uri: Uri.file(join(root, "other.txt")).toJSON(),
      text: "",
      languageId: "plaintext",
      version: 1,
      isDirty: false,
      eol: 1,
    };
    await page.evaluate(async ({ module, snapshot }) => {
      const fixture = await import(module);
      const invoke = (window as typeof window & {
        invokeActionProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeActionProvider;
      fixture.openProviderCommandModel(snapshot, invoke);
      fixture.registerNativeCodeActionProvider();
    }, { module, snapshot });

    await host.scanExtensions(extensions);
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await host.activateByEvent(session, "onStartupFinished");
    await registered.promise;
    expect(errors).toEqual([]);
    expect(await host.executeCommand(session, "fixture.queryActions")).toEqual({
      pending: [["Extract", true], ["Inline", true]],
      actions: ["Extract", "Inline"],
      all: ["Extract", "Inline", "Quick fix", "Legacy"],
      typed: true,
      edits: ["create", [0, 253], "extracted", "new($1)"],
      command: true,
      legacy: true,
      native: ["Native snippet", "source.fixAll", "native-code-actions:/draft.txt",
        "native($1)", "/fixture/before.ts", "/fixture/after.ts"],
      resolved: 1,
      kinds: ["refactor", "refactor", null],
    });
    expect(existsSync(join(root, "extracted.txt"))).toBe(false);
    await expect.poll(() => released).toBe(3);
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
