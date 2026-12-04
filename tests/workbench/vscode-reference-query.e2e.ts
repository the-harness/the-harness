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
  const extra = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, "z-extension.reference");
  const virtual = vscode.Uri.parse("fixture-reference://host/source.txt?edition=1#symbol");
  const range = new vscode.Range(0, 6, 0, 12);
  subscriptions.push(
    vscode.languages.registerReferenceProvider({ scheme: "file", pattern: "**/*.reference" }, {
      provideReferences(document, position, context, token) {
        if (document !== source || document.getText() !== "dirty symbol" ||
            !(position instanceof vscode.Position) || position.character !== 7 ||
            !context.includeDeclaration || token.isCancellationRequested)
          throw new Error("Unexpected extension reference query");
        const duplicate = new vscode.Location(source.uri, range);
        return [new vscode.Location(extra, range), duplicate, duplicate];
      },
    }),
    vscode.workspace.registerTextDocumentContentProvider(virtual.scheme, {
      provideTextDocumentContent: () => "virtual symbol",
    }),
    vscode.languages.registerReferenceProvider({ scheme: virtual.scheme }, {
      provideReferences(document) {
        if (document.getText() !== "virtual symbol" || document.uri.toString() !== virtual.toString())
          throw new Error("Unexpected virtual document");
        return [new vscode.Location(document.uri, range)];
      },
    }),
    vscode.commands.registerCommand("fixture.queryReferences", async (useVirtual) => {
      const locations = await vscode.commands.executeCommand(
        "vscode.executeReferenceProvider", useVirtual ? virtual : source.uri, new vscode.Position(0, 7),
      );
      return locations.map(location => {
        if (!(location instanceof vscode.Location) || !(location.uri instanceof vscode.Uri) ||
            !(location.range instanceof vscode.Range) || !location.range.isEqual(range))
          throw new Error("Expected a typed reference location");
        return location.uri.toString();
      });
    }),
  );
};
`;

test("reference queries combine Monaco and extension providers without duplicating resource locations", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-reference-query-"));
  const extensions = join(root, "extensions");
  const extension = join(extensions, "references");
  await mkdir(extension, { recursive: true });
  await writeFile(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "reference-query",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onStartupFinished"],
    }),
  );
  await writeFile(join(extension, "extension.cjs"), extensionSource);
  const source = Uri.file(join(root, "source.reference"));
  const browserTarget = Uri.file(join(root, "a-browser.reference"));
  const extensionTarget = Uri.file(join(root, "z-extension.reference"));
  const snapshot: TextDocumentSnapshot = {
    uri: source.toJSON(),
    text: "dirty symbol",
    languageId: "plaintext",
    version: 2,
    isDirty: true,
    eol: 1,
  };
  const { service, dispose } = await createExtensionHostFixture();
  const session = "reference-query";
  const registered = Promise.withResolvers<void>();
  let registrations = 0;
  let editorRegistry = true;
  const off = service.onMainThreadCall(async (id, method, args, request) => {
    try {
      let result: unknown;
      if (method === "workspace.resolveDocumentLanguage") result = "plaintext";
      else if (method.startsWith("languages.") &&
        (editorRegistry || method !== "languages.executeReferenceProvider")) {
        result = await page.evaluate(
          async ({ id, method, args }) =>
            (await import("/tests/vscode-provider-commands.fixture.ts")).dispatchProviderCommand(
              id, method, args,
            ),
          { id, method, args },
        );
      }
      service.resolveMainCall(request, result);
      if (method === "languages.registerProvider" && ++registrations === 2) registered.resolve();
    } catch (error) {
      service.resolveMainCall(request, undefined, error as Error);
      if (method === "languages.registerProvider") registered.reject(error);
    }
  });
  try {
    await page.exposeFunction("invokeReferenceProvider", (id: string, command: string, args: unknown[]) =>
      service.executeCommand(id, command, ...args),
    );
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(async ({ snapshot, target }) => {
      const fixture = await import("/tests/vscode-provider-commands.fixture.ts");
      const invoke = (window as unknown as {
        invokeReferenceProvider(id: string, command: string, args: unknown[]): Promise<unknown>;
      }).invokeReferenceProvider;
      fixture.addBrowserReferenceProvider(fixture.openProviderCommandModel(snapshot, invoke), target);
    }, { snapshot, target: browserTarget.toJSON() });
    await service.scanExtensions(extensions);
    await service.startSession(session, [root], { documents: [snapshot], storageRoot: join(root, "storage") });
    await service.activateByEvent(session, "onStartupFinished");
    await registered.promise;

    const query = (virtual = false) => service.executeCommand(session, "fixture.queryReferences", virtual);
    expect(await query()).toEqual([browserTarget.toString(), source.toString(), extensionTarget.toString()]);
    expect(await query(true)).toEqual([
      Uri.parse("fixture-reference://host/source.txt?edition=1#symbol").toString(),
    ]);
    expect(await page.evaluate(async (uri) =>
      (await import("/tests/vscode-provider-commands.fixture.ts")).hasResourceQueryModel(uri),
    snapshot.uri)).toBe(false);

    editorRegistry = false;
    expect(await query()).toEqual([source.toString(), extensionTarget.toString()]);
  } finally {
    off();
    await dispose(session);
    await page.evaluate(async () => {
      (await import("/tests/vscode-provider-commands.fixture.ts")).closeProviderCommandModel();
    }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
