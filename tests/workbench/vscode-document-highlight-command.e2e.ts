import { expect, test } from "./fixtures.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const scheme = "highlight-fixture";
  const makeHighlight = (kind) => new v.DocumentHighlight(new v.Range(0, 0, 0, 5), kind);
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: () => "alpha alpha",
    }),
    v.languages.registerDocumentHighlightProvider({ scheme: "*" }, {
      provideDocumentHighlights: () => [makeHighlight(v.DocumentHighlightKind.Write)],
    }),
    v.languages.registerDocumentHighlightProvider({ scheme, pattern: "**/draft.txt" }, {
      provideDocumentHighlights(document, position) {
        if (document.uri.query !== "version=2" || document.getText() !== "alpha alpha" ||
            !(position instanceof v.Position)) throw new Error("Wrong document or position");
        if (position.character === 2) return undefined;
        if (position.character === 3) return [];
        return [makeHighlight(v.DocumentHighlightKind.Read)];
      },
    }),
    v.commands.registerCommand("fixture.highlights", async (character) => {
      const uri = v.Uri.parse("highlight-fixture:/draft.txt?version=2");
      const result = await v.commands.executeCommand(
        "vscode.executeDocumentHighlights", uri, new v.Position(0, character),
      );
      return result.map(highlight => ({
        typed: highlight instanceof v.DocumentHighlight && highlight.range instanceof v.Range,
        kind: highlight.kind,
        range: [highlight.range.start.line, highlight.range.start.character,
          highlight.range.end.line, highlight.range.end.character],
      }));
    }),
  );
};
`;

test("runs the document highlight command and honors provider fallback", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-document-highlight-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "highlights");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    publisher: "fixture", name: "highlights", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(directory, "index.cjs"), extension);

  const session = "document-highlight-command";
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
    await page.exposeFunction("invokeHighlightProvider",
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
        invokeHighlightProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeHighlightProvider;
      openProviderCommandModel(snapshot, invoke);
    }, { module, snapshot });

    await host.scanExtensions(extensions);
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await host.activateByEvent(session, "onStartupFinished");
    await registered.promise;
    expect(errors).toEqual([]);

    const query = (character: number) => host.executeCommand(session, "fixture.highlights", character);
    expect(await query(1)).toEqual([{ typed: true, kind: 1, range: [0, 0, 0, 5] }]);
    expect(await query(2)).toEqual([{ typed: true, kind: 2, range: [0, 0, 0, 5] }]);
    expect(await query(3)).toEqual([]);
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
