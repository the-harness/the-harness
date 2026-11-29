import * as monaco from "monaco-editor";
import type { Scope } from "@harness/di";
import { scopeKey } from "@harness/ui-di";
import { FileEditorService, FileEditorTabDescriptor } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-workbench";

function appScope(): Scope {
  const app = document.querySelector("#app") as Element & {
    __vue_app__: { _instance: { provides: Record<symbol, Scope> } };
  };
  return app.__vue_app__._instance.provides[scopeKey]!;
}

function fileEditor(file: string) {
  const scope = appScope();
  const files = scope.get(FileEditorService);
  const document = files.getDocument(file);
  if (!document) return undefined;
  for (const tab of scope.get(UiTabsService).tabs.values())
    if (tab.descriptor instanceof FileEditorTabDescriptor && tab.descriptor.documentId === document.id)
      return files.getEditorView(tab.tabId);
}

export function editorOptions(file: string, update?: monaco.editor.ITextModelUpdateOptions) {
  const editor = fileEditor(file);
  const model = editor?.getModel();
  if (!editor || !model) throw new Error(`Editor not mounted: ${file}`);
  if (update) model.updateOptions(update);
  const { tabSize, indentSize, insertSpaces } = model.getOptions();
  return {
    tabSize,
    indentSize,
    insertSpaces,
    cursorStyle: editor.getOption(monaco.editor.EditorOption.cursorStyle),
    lineNumbers: editor.getOption(monaco.editor.EditorOption.lineNumbers).renderType,
  };
}
