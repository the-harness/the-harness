import { Uri } from "@harness/vscode-types";
import * as monaco from "monaco-editor";

// File editor models are named by ui-editor, so the document URI of each is tracked here.
// Models outlive a hot update of this module, so their associations are carried over.
const fileUris: Map<monaco.editor.ITextModel, Uri> =
  import.meta.hot?.data["harness:file-uris"] ?? new Map();
if (import.meta.hot) import.meta.hot.data["harness:file-uris"] = fileUris;
const listeners = new Set<(model: monaco.editor.ITextModel, previous: Uri) => void>();

export function setModelDocumentUri(
  model: monaco.editor.ITextModel,
  resource: Uri | undefined,
): void {
  const previous = documentUri(model);
  if (resource) {
    if (!fileUris.has(model)) model.onWillDispose(() => setModelDocumentUri(model, undefined));
    fileUris.set(model, resource);
  } else fileUris.delete(model);
  if (previous.toString() === documentUri(model).toString()) return;
  for (const listener of listeners) listener(model, previous);
}

export function onDidChangeModelDocumentUri(
  listener: (model: monaco.editor.ITextModel, previous: Uri) => void,
): monaco.IDisposable {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

export function documentUri(model: monaco.editor.ITextModel): Uri {
  return fileUris.get(model) ?? Uri.from(model.uri);
}

export function documentUriForModel(resource: monaco.Uri): Uri {
  const model = monaco.editor.getModel(resource);
  return model ? documentUri(model) : Uri.from(resource);
}

export function modelsForDocument(uri: Uri): monaco.editor.ITextModel[] {
  const key = uri.toString();
  const models = [...fileUris]
    .filter(([, resource]) => resource.toString() === key)
    .map(([model]) => model);
  const own = monaco.editor.getModel(monaco.Uri.from(uri.toJSON()));
  return own && !fileUris.has(own) ? [own, ...models] : models;
}
