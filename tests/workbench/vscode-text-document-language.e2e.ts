import { expect, test } from "./component-fixtures.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

test("changes document mode in a live extension and FileEditorView while preserving content identity", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-language-change-"));
  const extensions = join(root, "extensions");
  const extension = join(extensions, "language");
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "audit",
    name: "language",
    version: "1.0.0",
    main: "./index.cjs",
    activationEvents: ["onStartupFinished"],
  }));
  writeFileSync(join(extension, "index.cjs"), `
const vscode = require("vscode");

exports.activate = context => {
  const file = vscode.workspace.textDocuments[0];
  const events = [];
  function record(kind) {
    return doc => {
      if (doc === file) events.push({ kind, language: doc.languageId, closed: doc.isClosed, version: doc.version });
    };
  }
  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument(record("close")),
    vscode.workspace.onDidOpenTextDocument(record("open")),
    vscode.workspace.onDidChangeTextDocument(() => events.push({ kind: "content" })),
    vscode.commands.registerCommand("audit.changeLanguage", async () => {
      const changed = await vscode.languages.setTextDocumentLanguage(file, "javascript");
      await vscode.languages.setTextDocumentLanguage(file, "javascript");
      let rejected = false;
      try {
        await vscode.languages.setTextDocumentLanguage(file, "unknown-fixture-language");
      } catch (error) {
        rejected = error.message.includes("Unknown language id");
      }

      const provider = vscode.workspace.registerTextDocumentContentProvider("fixture-mode", {
        provideTextDocumentContent: () => "virtual",
      });
      context.subscriptions.push(provider);
      const virtual = await vscode.workspace.openTextDocument(vscode.Uri.parse("fixture-mode:/note"));
      const changedVirtual = await vscode.languages.setTextDocumentLanguage(virtual, "json");

      context.subscriptions.push(vscode.workspace.registerNotebookSerializer("fixture-notebook", {
        deserializeNotebook: () => new vscode.NotebookData([]),
        serializeNotebook: () => new Uint8Array(),
      }));
      const notebook = await vscode.workspace.openNotebookDocument("fixture-notebook", new vscode.NotebookData([
        new vscode.NotebookCellData(vscode.NotebookCellKind.Code, "cell", "plaintext"),
      ]));
      const cell = notebook.cellAt(0).document;
      let notebookChange = false;
      const listener = vscode.workspace.onDidChangeNotebookDocument(event => {
        notebookChange = event.notebook === notebook && event.cellChanges[0]?.document === cell;
      });
      const changedCell = await vscode.languages.setTextDocumentLanguage(cell, "javascript");
      listener.dispose();

      return {
        same: changed === file,
        language: file.languageId,
        version: file.version,
        text: file.getText(),
        dirty: file.isDirty,
        events,
        rejected,
        virtual: changedVirtual === virtual && virtual.languageId === "json",
        notebook: changedCell === cell && notebookChange && notebook.isDirty,
      };
    }),
  );
};
`);
  const host = await createExtensionHostFixture();
  const session = "audit-language";
  const unlisten = host.service.onMainThreadCall(async (id, method, args, request) => {
    const result = method === "languages.setTextDocumentLanguage"
      ? await page.evaluate(
          async ({ id, method, args }) =>
            (await import("/tests/vscode-text-document-language.fixture.ts")).dispatchLanguageChange(
              id, method, args,
            ),
          { id, method, args },
        )
      : undefined;
    host.service.resolveMainCall(request, result);
  });
  try {
    await page.goto("/tests/empty.html");
    const initial = await page.evaluate(async () =>
      (await import("/tests/vscode-text-document-language.fixture.ts")).openLanguageFixture(),
    );
    await host.service.scanExtensions(extensions);
    await host.service.startSession(session, [initial.root], {
      documents: [initial.document],
      storageRoot: join(root, "storage"),
    });
    await host.service.activateByEvent(session, "onStartupFinished");
    const version = initial.document.version;
    expect(await host.service.executeCommand(session, "audit.changeLanguage")).toEqual({
      same: true,
      language: "javascript",
      version,
      text: "// working copy\n",
      dirty: true,
      events: [
        { kind: "close", language: "plaintext", closed: false, version },
        { kind: "open", language: "javascript", closed: false, version },
      ],
      rejected: true,
      virtual: true,
      notebook: true,
    });
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-text-document-language.fixture.ts")).inspectLanguageFixture(),
    )).toEqual({ language: "javascript", version, text: "// working copy\n", dirty: true });
  } finally {
    await host.dispose(session);
    unlisten();
    await page.evaluate(async () =>
      (await import("/tests/vscode-text-document-language.fixture.ts")).closeLanguageFixture(),
    );
      rmSync(root, { recursive: true, force: true });
}
});
