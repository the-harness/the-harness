import * as monaco from "monaco-editor";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { UiEditorService } from "@harness/ui-editor";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function open(root: string, path: string) {
  appScope().get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  await appScope().get(VscodeWindowCompatService).showTextDocument(Uri.file(path));
}

export function register(target: string) {
  return monaco.languages.registerLinkProvider("plaintext", {
    provideLinks: () => ({ links: [{
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 7 },
      url: monaco.Uri.file(target),
    }] }),
  });
}

export function registerBoundaries(missing: string, outside: string) {
  return monaco.languages.registerLinkProvider("plaintext", {
    provideLinks: (model) => ({ links: model.getValue() === "missing\noutside\n" ? [missing, outside].map((target, index) => ({
      range: { startLineNumber: index + 1, startColumn: 1, endLineNumber: index + 1, endColumn: 8 },
      url: monaco.Uri.file(target),
    })) : [] }),
  });
}

export function linkPoint(lineNumber = 1, column = 3) {
  const editor = monaco.editor.getEditors().find((editor) => editor.hasTextFocus())!;
  const point = editor.getScrolledVisiblePosition({ lineNumber, column })!;
  const bounds = editor.getDomNode()!.getBoundingClientRect();
  return { x: bounds.x + point.left + 2, y: bounds.y + point.top + point.height / 2 };
}

export function activePath() {
  return appScope().get(VscodeWindowCompatService).activeTextEditor.value?.document.fileName;
}

export function documents() {
  return [...appScope().get(UiEditorService).documents.values()].map(({ displayPath, content, error }) => ({ path: displayPath, content, error }));
}
