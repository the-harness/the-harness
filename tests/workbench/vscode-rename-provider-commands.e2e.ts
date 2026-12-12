import { expect, test } from "./fixtures.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const scheme = "extension-rename";
  const uri = v.Uri.parse("extension-rename:/draft.ts?rev=2");
  const nativeUri = v.Uri.parse("native-rename:/draft.ts");
  const range = new v.Range(0, 0, 0, 6);
  const supplied = new Map();
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: () => "symbol value",
    }),
    v.workspace.registerTextDocumentContentProvider(nativeUri.scheme, {
      provideTextDocumentContent: () => "name value",
    }),
    v.languages.registerRenameProvider({ scheme }, {
      prepareRename(document, position, token) {
        if (document.uri.toString() !== uri.toString() || document.getText() !== "symbol value" ||
            !(position instanceof v.Position) || token.isCancellationRequested)
          throw new Error("Wrong rename document or position");
        if (position.character === 4) throw new Error("Protected symbol");
        return { range, placeholder: "provided placeholder" };
      },
      provideRenameEdits(document, position, name, token) {
        if (arguments.length !== 4 || document.uri.toString() !== uri.toString() ||
            !(position instanceof v.Position) || token.isCancellationRequested)
          throw new Error("Wrong rename arguments");
        if (name === "blocked") throw "Name rejected";
        const edit = new v.WorkspaceEdit();
        const target = v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, "created.ts");
        edit.createFile(target, { contents: new Uint8Array([0, 254]) });
        edit.replace(target, range, name);
        edit.set(uri, [v.SnippetTextEdit.insert(position, new v.SnippetString("chosen($1)"))]);
        edit.set(uri, [v.NotebookEdit.updateNotebookMetadata({ label: name })]);
        supplied.set(name, edit);
        return edit;
      },
    }),
    v.commands.registerCommand("fixture.queryRename", async () => {
      const position = new v.Position(0, 2);
      const prepare = (uri, position) => v.commands.executeCommand("vscode.prepareRename", uri, position);
      const rename = (uri, name) => v.commands.executeCommand(
        "vscode.executeDocumentRenameProvider", uri, position, name,
      );
      const failure = async (run) => {
        try { await run(); return null; } catch (error) { return error.message; }
      };
      const [location, nativeLocation] = await Promise.all([prepare(uri, position), prepare(nativeUri, position)]);
      const [first, second, native] = await Promise.all([
        rename(uri, "first"), rename(uri, "second"), rename(nativeUri, "builtin"),
      ]);
      const entries = first._allEntries();
      return {
        prepared: location.range instanceof v.Range && location.range.isEqual(range) && location.placeholder,
        nativePlaceholder: nativeLocation.placeholder,
        original: first === supplied.get("first") && second === supplied.get("second"),
        order: entries.map(entry => entry.type),
        bytes: Array.from(entries[0].options.contents),
        text: [entries[1].edit.newText, second._allEntries()[1].edit.newText],
        native: native._allEntries().map(entry => entry.type === "text"
          ? [entry.uri.toString(), entry.edit instanceof v.TextEdit, entry.edit.range.end.character, entry.edit.newText]
          : [entry.uri.path, entry.target.path, entry.options.overwrite]),
        rejectedPrepare: await failure(() => prepare(uri, new v.Position(0, 4))),
        rejectedName: await failure(() => rename(uri, "blocked")),
      };
    }),
  );
};
`;

test("queries rename providers without applying or flattening their edits", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-rename-query-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "rename");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    publisher: "fixture", name: "rename", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(directory, "index.cjs"), extension);

  const session = "rename-query";
  const module = "/tests/vscode-provider-commands.fixture.ts";
  const registered = Promise.withResolvers<void>();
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
    await page.exposeFunction("invokeRenameProvider",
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
      const fixture = await import(module);
      const invoke = (window as typeof window & {
        invokeRenameProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeRenameProvider;
      fixture.openProviderCommandModel(snapshot, invoke);
      fixture.registerNativeRenameProvider();
    }, { module, snapshot });

    await host.scanExtensions(extensions);
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await host.activateByEvent(session, "onStartupFinished");
    await registered.promise;
    expect(errors).toEqual([]);
    expect(await host.executeCommand(session, "fixture.queryRename")).toEqual({
      prepared: "provided placeholder",
      nativePlaceholder: "name",
      original: true,
      order: ["create", "text", "snippet", "notebook"],
      bytes: [0, 254],
      text: ["first", "second"],
      native: [
        ["native-rename:/draft.ts", true, 4, "builtin"],
        ["/fixture/before.ts", "/fixture/after.ts", false],
      ],
      rejectedPrepare: expect.stringContaining("Protected symbol"),
      rejectedName: expect.stringContaining("Name rejected"),
    });
    expect(existsSync(join(root, "created.ts"))).toBe(false);
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
});
