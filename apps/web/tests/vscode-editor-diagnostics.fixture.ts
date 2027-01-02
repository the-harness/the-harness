import * as monaco from "monaco-editor";
import { Uri } from "../../../packages/vscode-types/src/index.ts";

const owner = "fixture-editor-native";

function modelsForPath(path: string): monaco.editor.ITextModel[] {
  const target = Uri.file(path).toString();
  const name = path.split("/").pop();
  return monaco.editor.getModels().filter(
    (model) =>
      model.uri.toString() === target ||
      (model.uri.scheme === "harness-editor" && !!name && model.uri.path.endsWith(`/${name}`)),
  );
}

function documentModel(path: string): monaco.editor.ITextModel {
  const model = modelsForPath(path)[0];
  if (!model) throw new Error(`Model not found: ${path}`);
  return model;
}

export function publishNativeDiagnostic(path: string, createModel = false): void {
  const model = createModel
    ? monaco.editor.createModel("fixture content", "plaintext", monaco.Uri.file(path))
    : documentModel(path);
  monaco.editor.setModelMarkers(model, owner, [
    {
      message: "Editor lint",
      source: "monaco-fixture",
      severity: monaco.MarkerSeverity.Warning,
      startLineNumber: 1,
      startColumn: 2,
      endLineNumber: 1,
      endColumn: 6,
      code: { value: "E001", target: monaco.Uri.parse("https://example.org/docs#E001") },
      tags: [monaco.MarkerTag.Unnecessary],
      relatedInformation: [
        {
          resource: model.uri,
          message: "Original value",
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 2,
        },
      ],
    },
  ]);
}

export function clearNativeDiagnostic(path: string): void {
  monaco.editor.setModelMarkers(documentModel(path), owner, []);
}

export function markerMessages(path: string): string[] {
  return modelsForPath(path)
    .flatMap((model) => monaco.editor.getModelMarkers({ resource: model.uri }))
    .map(({ message }) => message)
    .sort();
}
