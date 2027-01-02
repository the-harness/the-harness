import { appScope } from "./app-scope.ts";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
export function saveAll() {
  return appScope().get(VscodeWindowCompatService).saveAllFileEditors();
}
import { UiEditorService } from "@harness/ui-editor";
export function workingCopies() {
  return [...appScope().get(UiEditorService).documents.values()].map(doc => ({ path: doc.displayPath, text: doc.content, saved: doc.savedContent }));
}
