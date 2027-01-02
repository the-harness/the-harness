import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import TypeScriptWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import { effectScope, shallowRef } from "vue";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { createMainThreadLanguages } from "../../../packages/vscode-ext-host/src/main-thread/languages.ts";
import {
  TextDocumentData,
  Uri,
  type TextDocumentSnapshot,
} from "../../../packages/vscode-types/src/index.ts";

let handle: ((id: string, method: string, args: unknown[]) => Promise<unknown>) | undefined;
let close: (() => void) | undefined;

export function openProviderCommandModel(
  snapshot: TextDocumentSnapshot,
  execute: Parameters<typeof createMainThreadLanguages>[1],
  unloaded: readonly TextDocumentSnapshot[] = [],
) {
  (self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment ??= {
    getWorker(_id, label) {
      if (label === "json") return new JsonWorker();
      if (label === "javascript" || label === "typescript") return new TypeScriptWorker();
      return new EditorWorker();
    },
  };
  const scope = effectScope();
  const document = new TextDocumentData(snapshot);
  const textDocuments = shallowRef([document]);
  const fileUris = new Map<monaco.editor.ITextModel, Uri>();
  const workspaceCompat = {
    textDocuments,
    setModelDocumentUri(model: monaco.editor.ITextModel, resource: Uri | undefined) {
      if (resource) fileUris.set(model, resource);
      else fileUris.delete(model);
    },
    onDidChangeModelDocumentUri: () => ({ dispose() {} }),
    documentUri: (model: monaco.editor.ITextModel) => fileUris.get(model) ?? Uri.from(model.uri),
    documentUriForModel: (resource: monaco.Uri) => {
      const model = monaco.editor.getModel(resource);
      return model ? (fileUris.get(model) ?? Uri.from(model.uri)) : Uri.from(resource);
    },
    modelsForDocument: (uri: Uri) => {
      const key = uri.toString();
      return [...fileUris].filter(([, u]) => u.toString() === key).map(([m]) => m);
    },
  };
  const languages = scope.run(() =>
    runInInjectionContext(
      {
        get<T>(id: abstract new (...args: never[]) => T): T {
          const key: object = id;
          if (key === VscodeWorkspaceCompatService) return workspaceCompat as T;
          throw new Error(`Unexpected provider command fixture service: ${id.name}`);
        },
      },
      () => new VscodeLanguagesCompatService(),
    ),
  )!;
  const model = monaco.editor.createModel(document.getText(), document.languageId);
  if (document.uri.scheme === "file") workspaceCompat.setModelDocumentUri(model, document.uri);
  const bridge = createMainThreadLanguages(languages, execute);
  const client = Object.assign(Object.create(WorkspaceExtensionHostClient.prototype), {
    foregroundState: shallowRef(true),
    handleLanguages: bridge,
    handleWorkspace(method: string, args: unknown[]) {
      if (method !== "workspace.openTextDocument")
        throw new Error(`Unexpected workspace call: ${method}`);
      const uri = Uri.from(args[0] as TextDocumentSnapshot["uri"]).toString();
      const opened = unloaded.find((entry) => Uri.from(entry.uri).toString() === uri);
      if (!opened) throw new Error(`Missing fixture working copy: ${uri}`);
      textDocuments.value = [...textDocuments.value, new TextDocumentData(opened)];
      return opened;
    },
  }) as { handleMainCall(id: string, method: string, args: unknown[]): Promise<unknown> };
  handle = (id, method, args) => client.handleMainCall(id, method, args);
  close = () => {
    bridge.dispose();
    workspaceCompat.setModelDocumentUri(model, undefined);
    model.dispose();
    scope.stop();
  };
  return model.uri.toJSON();
}

export function dispatchProviderCommand(id: string, method: string, args: unknown[]) {
  if (!handle) throw new Error("Provider command model is unavailable");
  return handle(id, method, args);
}

export function registerNativeCodeActionProvider() {
  const registration = monaco.languages.registerCodeActionProvider(
    { scheme: "native-code-actions" },
    {
      provideCodeActions(model) {
        return {
          actions: [{
            title: "Native snippet",
            kind: "source.fixAll",
            edit: {
              edits: [
                {
                  resource: model.uri,
                  textEdit: {
                    range: new monaco.Range(1, 1, 1, 3),
                    text: "native($1)",
                    insertAsSnippet: true,
                  },
                  versionId: undefined,
                },
                {
                  oldResource: monaco.Uri.file("/fixture/before.ts"),
                  newResource: monaco.Uri.file("/fixture/after.ts"),
                },
              ],
            },
          }],
          dispose() {},
        };
      },
    },
    { providedCodeActionKinds: ["source.fixAll"] },
  );
  const closeModel = close;
  close = () => {
    registration.dispose();
    closeModel?.();
  };
}

export function hasResourceQueryModel(uri: TextDocumentSnapshot["uri"]) {
  return !!monaco.editor.getModel(monaco.Uri.from(uri));
}

export function addBrowserReferenceProvider(
  alias: TextDocumentSnapshot["uri"],
  target: TextDocumentSnapshot["uri"],
) {
  const previous = close;
  const registration = monaco.languages.registerReferenceProvider(
    { language: "plaintext", scheme: "file", pattern: "**/*.reference" },
    {
      provideReferences(model, position, context) {
        if (model.getValue() !== "dirty symbol" || position.column !== 8 || !context.includeDeclaration)
          throw new Error("Unexpected browser reference query");
        const range = new monaco.Range(1, 7, 1, 13);
        return [{ uri: monaco.Uri.from(alias), range }, { uri: monaco.Uri.from(target), range }];
      },
    },
  );
  close = () => {
    registration.dispose();
    previous?.();
  };
}

export function closeProviderCommandModel() {
  close?.();
  close = undefined;
  handle = undefined;
}

export function addBrowserImplementationProvider(target: TextDocumentSnapshot["uri"]) {
  const previous = close;
  const registration = monaco.languages.registerImplementationProvider(
    { language: "plaintext", scheme: "file", pattern: "**/*.fixture" },
    {
      provideImplementation(model, position) {
        if (model.getValue() !== "dirty symbol" || position.column !== 3)
          throw new Error("Unexpected browser implementation query");
        return { uri: monaco.Uri.from(target), range: new monaco.Range(1, 2, 1, 5) };
      },
    },
  );
  close = () => {
    registration.dispose();
    previous?.();
  };
}

export function registerNativeRenameProvider() {
  const registration = monaco.languages.registerRenameProvider({ scheme: "native-rename" }, {
    provideRenameEdits(model, _position, newName) {
      return {
        edits: [
          {
            resource: model.uri,
            textEdit: { range: new monaco.Range(1, 1, 1, 5), text: newName },
            versionId: undefined,
          },
          {
            oldResource: monaco.Uri.file("/fixture/before.ts"),
            newResource: monaco.Uri.file("/fixture/after.ts"),
            options: { overwrite: false },
          },
        ],
      };
    },
  });
  const closeModel = close;
  close = () => {
    registration.dispose();
    closeModel?.();
  };
}
