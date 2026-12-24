import { expect, test } from "./fixtures.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const scheme = "completion-fixture";
  const uri = v.Uri.parse("completion-fixture:/draft.txt?rev=2");
  const payload = {};
  payload.self = payload;
  const contexts = [];
  let resolved = 0;
  let fallbackCalls = 0;
  let first;
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: () => "identifier",
    }),
    v.languages.registerCompletionItemProvider({ scheme: "*" }, {
      provideCompletionItems() {
        fallbackCalls++;
        return [new v.CompletionItem("fallback")];
      },
    }),
    v.languages.registerCompletionItemProvider({ scheme }, {
      provideCompletionItems(document, position, token, context) {
        if (document.uri.toString() !== uri.toString() || document.getText() !== "identifier" ||
            !(position instanceof v.Position) || token.isCancellationRequested) {
          throw new Error("Wrong document, position or token");
        }
        contexts.push({ kind: context.triggerKind, character: context.triggerCharacter ?? null });
        if (position.character === 0) return [];
        first = new v.CompletionItem({ label: "alpha", detail: "()" }, v.CompletionItemKind.Method);
        first.sortText = "a";
        first.insertText = new v.SnippetString("alpha($1)");
        first.range = { inserting: new v.Range(0, 0, 0, 2), replacing: new v.Range(0, 0, 0, 5) };
        first.command = { title: "Accept", command: "fixture.accept", arguments: [payload] };
        const second = new v.CompletionItem("beta", v.CompletionItemKind.Variable);
        second.sortText = "b";
        second.range = new v.Range(0, 0, 0, 5);
        second.keepWhitespace = true;
        return new v.CompletionList([second, first], true);
      },
      resolveCompletionItem(item) {
        if (item !== first) throw new Error("Resolved the wrong item or lost object identity");
        resolved++;
        item.documentation = new v.MarkdownString("Details");
        item.documentation.baseUri = uri;
        item.additionalTextEdits = [v.TextEdit.insert(new v.Position(0, 10), "!")];
        return item;
      },
    }, "."),
    v.commands.registerCommand("fixture.accept", (argument) => argument === payload),
    v.commands.registerCommand("fixture.queryCompletion", async () => {
      const list = await v.commands.executeCommand(
        "vscode.executeCompletionItemProvider", uri, new v.Position(0, 2), ".", 1,
      );
      const fallback = await v.commands.executeCommand(
        "vscode.executeCompletionItemProvider", uri, new v.Position(0, 0),
      );
      const [alpha, beta] = list.items;
      const accepted = await v.commands.executeCommand(alpha.command.command, ...alpha.command.arguments);
      return {
        list: list instanceof v.CompletionList && list.isIncomplete,
        kinds: list.items.map(item => item.kind),
        typed: alpha instanceof v.CompletionItem && alpha.insertText instanceof v.SnippetString &&
          alpha.range.inserting instanceof v.Range && alpha.range.replacing instanceof v.Range &&
          alpha.documentation instanceof v.MarkdownString && alpha.documentation.baseUri instanceof v.Uri &&
          alpha.additionalTextEdits[0] instanceof v.TextEdit && beta.textEdit instanceof v.TextEdit,
        details: [alpha.documentation.value, alpha.insertText.value, alpha.range.replacing.end.character,
          alpha.additionalTextEdits[0].newText, beta.keepWhitespace],
        accepted,
        fallback: fallback.items.map(item => item.label),
        fallbackCalls,
        resolved,
        contexts,
      };
    }),
  );
};
`;

test("queries and resolves snippets while preserving completion command arguments", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-completion-query-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "completion");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    publisher: "fixture", name: "completion", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(directory, "index.cjs"), extension);

  const session = "completion-provider-query";
  const module = "/tests/vscode-provider-commands.fixture.ts";
  const registered = Promise.withResolvers<void>();
  let providers = 0;
  const { host, dispose, errors } = await createBuiltinLanguageHost(root, async (id, method, args) => {
    if (!method.startsWith("languages.")) return { handled: false };
    try {
      const result = await page.evaluate(({ module, id, method, args }) =>
        import(module).then((fixture) => fixture.dispatchProviderCommand(id, method, args)),
        { module, id, method, args },
      );
      return { handled: true, result };
    } finally {
      if (method === "languages.registerProvider" && ++providers === 2) registered.resolve();
    }
  });
  try {
    await page.exposeFunction("invokeCompletionProvider",
      (id: string, command: string, args: unknown[]) => host.executeCommand(id, command, ...args));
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
      const { openProviderCommandModel } = await import(module);
      const invoke = (window as typeof window & {
        invokeCompletionProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeCompletionProvider;
      openProviderCommandModel(snapshot, invoke);
    }, { module, snapshot });

    await host.scanExtensions(extensions);
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await host.activateByEvent(session, "onStartupFinished");
    await registered.promise;
    expect(errors).toEqual([]);
    expect(await host.executeCommand(session, "fixture.queryCompletion")).toEqual({
      list: true,
      kinds: [1, 5],
      typed: true,
      details: ["Details", "alpha($1)", 5, "!", true],
      accepted: true,
      fallback: ["fallback"],
      fallbackCalls: 1,
      resolved: 1,
      contexts: [{ kind: 1, character: "." }, { kind: 0, character: null }],
    });
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
