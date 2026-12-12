import { expect, test } from "./fixtures.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const uri = v.Uri.parse("hint-query:/draft.txt?rev=2");
  const queryRange = new v.Range(0, 1, 0, 7);
  const payload = {};
  payload.self = payload;
  let resolved = 0;
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(uri.scheme, {
      provideTextDocumentContent: () => "alpha beta",
    }),
    v.languages.registerInlayHintsProvider({ scheme: uri.scheme }, {
      provideInlayHints(document, range, token) {
        if (document.uri.toString() !== uri.toString() || document.getText() !== "alpha beta" ||
            !(range instanceof v.Range) || !range.isEqual(queryRange) || token.isCancellationRequested) {
          throw new Error("Wrong inlay document or range");
        }
        const part = new v.InlayHintLabelPart(": type");
        part.tooltip = new v.MarkdownString("Part documentation");
        part.tooltip.baseUri = uri;
        part.location = new v.Location(uri, new v.Range(0, 0, 0, 5));
        part.command = { title: "Inspect", command: "fixture.inspectHint", arguments: [payload] };
        const editorPart = new v.InlayHintLabelPart(" help");
        editorPart.command = { title: "Help", command: "editor.action.showHover" };
        const hint = new v.InlayHint(new v.Position(0, 2), [part, editorPart], v.InlayHintKind.Type);
        hint.tooltip = new v.MarkdownString("Hint documentation");
        hint.paddingLeft = true;
        hint.textEdits = [v.TextEdit.insert(new v.Position(0, 2), ": type")];
        return [hint];
      },
      resolveInlayHint(hint) {
        resolved++;
        return hint;
      },
    }),
    v.languages.registerInlayHintsProvider({ scheme: uri.scheme }, {
      provideInlayHints: () => [new v.InlayHint(new v.Position(0, 6), "name:")],
    }),
    v.commands.registerCommand("fixture.inspectHint", (arg) => arg === payload),
    v.commands.registerCommand("fixture.queryHints", async () => {
      const hints = await v.commands.executeCommand("vscode.executeInlayHintProvider", uri, queryRange);
      const [early, late] = hints;
      const [label] = early.label;
      const executed = await v.commands.executeCommand(label.command.command, ...label.command.arguments);
      return {
        positions: hints.map(hint => hint.position.character),
        typed: early instanceof v.InlayHint && early.position instanceof v.Position &&
          label instanceof v.InlayHintLabelPart && label.tooltip instanceof v.MarkdownString &&
          label.tooltip.baseUri instanceof v.Uri && label.location instanceof v.Location &&
          label.location.range instanceof v.Range && early.tooltip instanceof v.MarkdownString &&
          early.textEdits[0] instanceof v.TextEdit,
        props: [early.kind, early.paddingLeft, early.textEdits[0].newText, late.label,
          label.location.uri.toString(true), label.tooltip.value, early.tooltip.value],
        editorCommand: early.label[1].command.command,
        executed,
        resolved,
      };
    }),
  );
};
`;

test("queries ordered and typed inlay hints while retaining their label commands", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-inlay-hint-query-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "hints");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    publisher: "fixture", name: "hints", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(directory, "index.cjs"), extension);

  const session = "inlay-hint-query";
  const module = "/tests/vscode-provider-commands.fixture.ts";
  const registered = Promise.withResolvers<void>();
  let providers = 0;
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
      if (method === "languages.registerProvider" && ++providers === 2) registered.resolve();
    }
  });
  try {
    await page.exposeFunction("invokeInlayProvider",
      async (id: string, command: string, args: unknown[]) => {
        const value = await host.executeCommand(id, command, ...args);
        if (command.startsWith("__lang.releaseInlayHint.")) released++;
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
      const { openProviderCommandModel } = await import(module);
      const invoke = (window as typeof window & {
        invokeInlayProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeInlayProvider;
      openProviderCommandModel(snapshot, invoke);
    }, { module, snapshot });

    await host.scanExtensions(extensions);
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await host.activateByEvent(session, "onStartupFinished");
    await registered.promise;
    expect(errors).toEqual([]);
    expect(await host.executeCommand(session, "fixture.queryHints")).toEqual({
      positions: [2, 6],
      typed: true,
      props: [1, true, ": type", "name:", "hint-query:/draft.txt?rev=2",
        "Part documentation", "Hint documentation"],
      editorCommand: "editor.action.showHover",
      executed: true,
      resolved: 0,
    });
    await expect.poll(() => released).toBe(2);
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
