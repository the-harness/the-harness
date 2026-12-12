import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

const extensionSource = String.raw`
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  const type = "fixture.notebook";
  const options = {
    transientOutputs: true,
    transientCellMetadata: { scratch: true },
    transientDocumentMetadata: { session: true },
  };
  const serializer = {
    deserializeNotebook: () => new vscode.NotebookData([]),
    serializeNotebook: () => new Uint8Array(),
  };
  const registration = vscode.workspace.registerNotebookSerializer(type, serializer, options);
  const files = new vscode.EventEmitter();
  subscriptions.push(
    registration,
    vscode.workspace.registerNotebookSerializer("fixture.serializerOnly", serializer),
    files,
    vscode.workspace.registerFileSystemProvider("fixture-notebook", {
      onDidChangeFile: files.event,
      readFile: () => new Uint8Array(),
    }),
    vscode.commands.registerCommand("fixture.notebookReady", () => true),
    vscode.commands.registerCommand("fixture.notebookOpen", async (path) => {
      const uri = vscode.Uri.from({ scheme: "fixture-notebook", path });
      return (await vscode.workspace.openNotebookDocument(uri)).notebookType;
    }),
    vscode.commands.registerCommand("fixture.mutateNotebookDiscovery", async () => {
      const [provider] = await vscode.commands.executeCommand("vscode.resolveNotebookContentProviders");
      provider.displayName = "changed";
      provider.filenamePattern[0].include = "*.wrong";
      provider.options.transientCellMetadata.scratch = false;
      options.transientDocumentMetadata.session = false;
      registration.dispose();
    }),
  );
};
`;

it("discovers notebook providers from manifests and keeps serializer metadata with its contribution", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "notebook-provider-discovery-"));
  const extensions = join(root, "extensions");
  const primary = join(extensions, "primary");
  const additional = join(root, "additional");
  const secondary = join(additional, "secondary");
  mkdirSync(primary, { recursive: true });
  mkdirSync(secondary, { recursive: true });
  writeFileSync(
    join(primary, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "primary-notebook",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onCommand:fixture.notebookReady", "onNotebook:fixture.notebook"],
      contributes: {
        notebooks: [{
          type: "fixture.notebook",
          displayName: "%notebook.name%",
          selector: [
            { filenamePattern: "*.testnb", excludeFileNamePattern: "*.skip.testnb" },
            { filenamePattern: "*.testbook" },
          ],
        }],
      },
    }),
  );
  writeFileSync(join(primary, "extension.cjs"), extensionSource);
  writeFileSync(
    join(primary, "package.nls.json"),
    JSON.stringify({ "notebook.name": { message: "Primary Notebook", comment: [] } }),
  );
  writeFileSync(
    join(secondary, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "secondary-notebook",
      version: "1.0.0",
      contributes: {
        notebooks: [
          {
            type: "fixture.notebook",
            displayName: "Secondary Notebook",
            selector: [{ filenamePattern: "*.alternate" }],
          },
          { type: "fixture.another", displayName: "%missing.notebook%" },
        ],
      },
    }),
  );
  const defaults = {
    transientOutputs: false,
    transientCellMetadata: {},
    transientDocumentMetadata: {},
  };
  const primaryInfo = {
    viewType: "fixture.notebook",
    displayName: "Primary Notebook",
    filenamePattern: [
      { include: "*.testnb", exclude: "*.skip.testnb" },
      { include: "*.testbook", exclude: "" },
    ],
    options: defaults,
  };
  const activeInfo = {
    ...primaryInfo,
    options: {
      transientOutputs: true,
      transientCellMetadata: { scratch: true },
      transientDocumentMetadata: { session: true },
    },
  };
  const secondType = {
    viewType: "fixture.another",
    displayName: "%missing.notebook%",
    filenamePattern: [],
    options: defaults,
  };
  const { service, dispose } = await createExtensionHostFixture();
  const session = "notebook-provider-discovery";
  const off = service.onMainThreadCall(async (_session, _method, _args, request) => {
    service.resolveMainCall(request, undefined);
  });
  try {
    await service.scanExtensions(extensions);
    await service.startSession(session, [root], { storageRoot: join(root, "host-storage") });
    const query = () => service.executeCommand(session, "vscode.resolveNotebookContentProviders");
    assert.deepEqual(await query(), [primaryInfo]);
    assert.equal(await service.executeCommand(session, "fixture.notebookReady"), true);
    assert.deepEqual(await query(), [activeInfo]);
    assert.equal(
      await service.executeCommand(session, "fixture.notebookOpen", "/valid.testnb"),
      "fixture.notebook",
    );
    await assert.rejects(
      service.executeCommand(session, "fixture.notebookOpen", "/ignored.skip.testnb"),
      /No notebook type is registered/,
    );
    await service.executeCommand(session, "fixture.mutateNotebookDiscovery");
    assert.deepEqual(await query(), [activeInfo]);

    writeFileSync(
      join(primary, "package.nls.json"),
      JSON.stringify({ "notebook.name": "Renamed Notebook" }),
    );
    await service.scanExtensions(extensions);
    const renamedInfo = { ...activeInfo, displayName: "Renamed Notebook" };
    assert.deepEqual(await query(), [renamedInfo]);
    await service.scanExtensions(additional);
    assert.deepEqual(await query(), [renamedInfo, secondType]);
    assert.equal(await service.removeExtension("regression.primary-notebook"), true);
    assert.deepEqual(await query(), [{
      viewType: "fixture.notebook",
      displayName: "Secondary Notebook",
      filenamePattern: [{ include: "*.alternate", exclude: "" }],
      options: defaults,
    }, secondType]);
  } finally {
    await dispose(session);
    off();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
