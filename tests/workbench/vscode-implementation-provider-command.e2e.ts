import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

const extensionSource = String.raw`
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  const source = vscode.workspace.textDocuments[0];
  const virtual = vscode.Uri.parse("fixture-implementation://test/implementation?rev=1#target");
  const range = new vscode.Range(0, 1, 0, 4);
  const targetRange = new vscode.Range(0, 0, 0, 10);
  subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(virtual.scheme, {
      provideTextDocumentContent: () => "virtual implementation",
    }),
    vscode.languages.registerImplementationProvider({ scheme: "file", pattern: "**/*.fixture" }, {
      provideImplementation(document, position, token) {
        if (document !== source || document.getText() !== "dirty symbol" ||
            !(position instanceof vscode.Position) || position.character !== 2 || token.isCancellationRequested)
          throw new Error("Incorrect implementation provider arguments");
        const result = {
          targetUri: vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, "z-implementation.fixture"),
          targetRange,
          targetSelectionRange: range,
          originSelectionRange: range,
        };
        return [result, result];
      },
    }),
    vscode.languages.registerImplementationProvider({ scheme: virtual.scheme }, {
      provideImplementation(document) {
        if (document.uri.toString() !== virtual.toString() || document.getText() !== "virtual implementation")
          throw new Error("Incorrect implementation virtual document");
        return new vscode.Location(document.uri, range);
      },
    }),
    vscode.commands.registerCommand("fixture.implementations", async (useVirtual) => {
      const values = await vscode.commands.executeCommand(
        "vscode.executeImplementationProvider",
        useVirtual ? virtual : source.uri,
        new vscode.Position(0, 2),
      );
      return values.map(value => {
        if ("targetUri" in value) {
          if (!(value.targetUri instanceof vscode.Uri) || !value.targetRange.isEqual(targetRange) ||
              !value.targetSelectionRange.isEqual(range) || !value.originSelectionRange.isEqual(range))
            throw new Error("Incorrect implementation link");
          return value.targetUri.toString();
        }
        if (!(value instanceof vscode.Location) || !(value.uri instanceof vscode.Uri) ||
            !value.range.isEqual(range)) throw new Error("Incorrect implementation location");
        return value.uri.toString();
      });
    }),
  );
};
`;

test("implementation queries use the editor registry and preserve implementation links", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-implementation-query-"));
  const extensions = join(root, "extensions");
  const extension = join(extensions, "fixture");
  await mkdir(extension, { recursive: true });
  await writeFile(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "implementation-query",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onStartupFinished"],
    }),
  );
  await writeFile(join(extension, "extension.cjs"), extensionSource);
  const snapshot: TextDocumentSnapshot = {
    uri: Uri.file(join(root, "source.fixture")).toJSON(),
    text: "dirty symbol",
    languageId: "plaintext",
    version: 2,
    isDirty: true,
    eol: 1,
  };
  const browser = Uri.file(join(root, "a-implementation.fixture"));
  const worker = Uri.file(join(root, "z-implementation.fixture"));
  const virtual = Uri.parse("fixture-implementation://test/implementation?rev=1#target");
  const { service, dispose } = await createExtensionHostFixture();
  const session = "implementation-query";
  const module = "/tests/vscode-provider-commands.fixture.ts";
  const ready = Promise.withResolvers<void>();
  let registered = 0;
  let editorRegistryAvailable = true;
  const off = service.onMainThreadCall(async (id, method, args, request) => {
    try {
      const result = method.startsWith("languages.") &&
        (editorRegistryAvailable || method !== "languages.executeImplementationProvider")
        ? await page.evaluate(
            ({ module, id, method, args }) =>
              import(module).then(({ dispatchProviderCommand }) => dispatchProviderCommand(id, method, args)),
            { module, id, method, args },
          )
        : undefined;
      service.resolveMainCall(request, result);
      if (method === "languages.registerProvider" && ++registered === 2) ready.resolve();
    } catch (error) {
      service.resolveMainCall(request, undefined, error as Error);
      if (method === "languages.registerProvider") ready.reject(error);
    }
  });
  try {
    await page.exposeFunction("invokeImplementationProvider", (id: string, name: string, args: unknown[]) =>
      service.executeCommand(id, name, ...args),
    );
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(async ({ module, snapshot, target }) => {
      const fixture = await import(module);
      const invoke = (window as unknown as {
        invokeImplementationProvider(id: string, name: string, args: unknown[]): Promise<unknown>;
      }).invokeImplementationProvider;
      fixture.openProviderCommandModel(snapshot, invoke);
      fixture.addBrowserImplementationProvider(target);
    }, { module, snapshot, target: browser.toJSON() });
    await service.scanExtensions(extensions);
    await service.startSession(session, [root], { documents: [snapshot], storageRoot: join(root, "storage") });
    await service.activateByEvent(session, "onStartupFinished");
    await ready.promise;

    const query = (useVirtual = false) => service.executeCommand(session, "fixture.implementations", useVirtual);
    expect(await query()).toEqual([browser.toString(), worker.toString()]);
    expect(await query(true)).toEqual([virtual.toString()]);
    expect(await page.evaluate(async ({ module, documents }) => {
      const { hasResourceQueryModel } = await import(module);
      return documents.some(hasResourceQueryModel);
    }, { module, documents: [snapshot.uri, virtual.toJSON()] })).toBe(false);
    editorRegistryAvailable = false;
    const background = await query() as string[];
    expect(new Set(background)).toEqual(new Set([worker.toString()]));
  } finally {
    off();
    await dispose(session);
    await page.evaluate(async (module) => (await import(module)).closeProviderCommandModel(), module);
    await rm(root, { recursive: true, force: true });
  }
});
