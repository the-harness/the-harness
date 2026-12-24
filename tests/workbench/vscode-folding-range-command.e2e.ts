import { expect, test } from "./fixtures.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const scheme = "folding-fixture";
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: () => "header\nblock\ncomment\nend\nfooter",
    }),
    v.languages.registerFoldingRangeProvider({ scheme }, {
      provideFoldingRanges(document) {
        if (document.uri.query !== "version=3" || document.lineAt(2).text !== "comment")
          throw new Error("Wrong virtual document");
        return [
          new v.FoldingRange(0, 3, v.FoldingRangeKind.Region),
          new v.FoldingRange(1, 2, v.FoldingRangeKind.Comment),
        ];
      },
    }),
    v.commands.registerCommand("fixture.foldingRanges", async (path) => {
      const uri = path ? v.Uri.file(path) : v.Uri.parse("folding-fixture:/fixture.txt?version=3");
      const ranges = await v.commands.executeCommand("vscode.executeFoldingRangeProvider", uri);
      return ranges.map(range => ({
        typed: range instanceof v.FoldingRange,
        start: range.start,
        end: range.end,
        kind: range.kind ?? null,
      }));
    }),
  );
};
`;

test("queries typed provider folds and the editor's indentation fallback", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-folding-range-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "folding");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    publisher: "fixture", name: "folding", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(directory, "index.cjs"), extension);

  const file = join(root, "indent.txt");
  const snapshot: TextDocumentSnapshot = {
    uri: Uri.file(file).toJSON(),
    text: "top\n  nested\n  again\nend",
    version: 1,
    languageId: "plaintext",
    isDirty: true,
    eol: 1,
  };
  const session = "folding-range-command";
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
    await page.exposeFunction("invokeFoldingProvider",
      (id: string, command: string, args: unknown[]) => host.executeCommand(id, command, ...args));
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(async ({ module, snapshot }) => {
      const { openProviderCommandModel } = await import(module);
      const invoke = (window as typeof window & {
        invokeFoldingProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeFoldingProvider;
      openProviderCommandModel(snapshot, invoke);
    }, { module, snapshot });

    await host.scanExtensions(extensions);
    await host.startSession(session, [root], { documents: [snapshot], storageRoot: join(root, "storage") });
    await host.activateByEvent(session, "onStartupFinished");
    await registered.promise;
    expect(errors).toEqual([]);

    expect(await host.executeCommand(session, "fixture.foldingRanges")).toEqual([
      { typed: true, start: 0, end: 3, kind: 3 },
      { typed: true, start: 1, end: 2, kind: 1 },
    ]);
    expect(await host.executeCommand(session, "fixture.foldingRanges", file)).toEqual([
      { typed: true, start: 0, end: 2, kind: null },
    ]);
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
