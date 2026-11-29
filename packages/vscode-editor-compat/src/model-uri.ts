import { Uri } from "@harness/vscode-types";
import * as monaco from "monaco-editor";

// Models outlive a hot update of this module, so their associations are carried over.
const fileUris: WeakMap<monaco.editor.ITextModel, () => Uri> =
  import.meta.hot?.data["harness:file-uris"] ?? new WeakMap();
if (import.meta.hot) import.meta.hot.data["harness:file-uris"] = fileUris;

export function associateFileModel(
  model: monaco.editor.ITextModel,
  resource: () => Uri,
): () => void {
  fileUris.set(model, resource);
  return () => {
    if (fileUris.get(model) === resource) fileUris.delete(model);
  };
}

export function documentUriForModel(resource: monaco.Uri): Uri {
  const model = monaco.editor.getModel(resource);
  return (model && fileUris.get(model)?.()) || Uri.from(resource);
}
