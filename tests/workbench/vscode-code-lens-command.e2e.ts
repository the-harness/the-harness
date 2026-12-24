import { expect, test } from "./fixtures.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";

const extension = String.raw`
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  const uri = v.Uri.parse("lens-query:/draft.txt?rev=2");
  const payload = {};
  payload.self = payload;
  const supplied = new WeakSet();
  const resolvedLines = [];
  const command = title => ({ title, command: "fixture.openLens", arguments: [payload] });
  const range = line => new v.Range(line, 0, line, 4);
  subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(uri.scheme, {
      provideTextDocumentContent: () => "first\nsecond\nthird",
    }),
    v.languages.registerCodeLensProvider({ scheme: uri.scheme }, {
      provideCodeLenses(document, token) {
        if (document.uri.toString() !== uri.toString() || document.lineAt(1).text !== "second" ||
            token.isCancellationRequested) {
          throw new Error("Wrong CodeLens document");
        }
        return [2, 0].map(line => {
          const lens = new v.CodeLens(range(line));
          supplied.add(lens);
          return lens;
        });
      },
      resolveCodeLens(lens) {
        if (!supplied.has(lens)) throw new Error("CodeLens object identity was lost");
        resolvedLines.push(lens.range.start.line);
        lens.command = command("Resolved");
        lens.range = range(2);
      },
    }),
    v.languages.registerCodeLensProvider({ scheme: uri.scheme }, {
      provideCodeLenses: () => [new v.CodeLens(range(1), command("Ready"))],
    }),
    v.commands.registerCommand("fixture.openLens", (arg) => arg === payload),
    v.commands.registerCommand("fixture.queryLenses", async () => {
      const query = (...options) => v.commands.executeCommand("vscode.executeCodeLensProvider", uri, ...options);
      const all = await query();
      const ready = await query(0);
      const one = await query(1);
      const resolved = one.find(lens => lens.command?.title === "Resolved");
      const executed = await v.commands.executeCommand(resolved.command.command, ...resolved.command.arguments);
      return {
        all: all.map(lens => [lens.range.start.line, lens.isResolved]),
        ready: ready.map(lens => lens.command.title),
        one: one.map(lens => [lens.range.start.line, lens.command.title]),
        typed: one.every(lens => lens instanceof v.CodeLens && lens.range instanceof v.Range),
        resolvedLines,
        executed,
      };
    }),
  );
};
`;

test("queries CodeLens with the requested resolution budget and retains original command arguments", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-code-lens-query-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "lenses");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    publisher: "fixture", name: "lenses", version: "1.0.0", main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  await writeFile(join(directory, "index.cjs"), extension);

  const session = "code-lens-query";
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
    await page.exposeFunction("invokeCodeLensProvider",
      async (id: string, command: string, args: unknown[]) => {
        const value = await host.executeCommand(id, command, ...args);
        if (command.startsWith("__lang.releaseCodeLens.")) released++;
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
        invokeCodeLensProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeCodeLensProvider;
      openProviderCommandModel(snapshot, invoke);
    }, { module, snapshot });

    await host.scanExtensions(extensions);
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await host.activateByEvent(session, "onStartupFinished");
    await registered.promise;
    expect(errors).toEqual([]);
    expect(await host.executeCommand(session, "fixture.queryLenses")).toEqual({
      all: [[0, false], [1, true], [2, false]],
      ready: ["Ready"],
      one: [[1, "Ready"], [0, "Resolved"]],
      typed: true,
      resolvedLines: [0],
      executed: true,
    });
    await expect.poll(() => released).toBe(6);
  } finally {
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
