import * as monaco from "monaco-editor";
import { UiEditorService, FileEditorTabDescriptor } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-tabs";
import { appScope } from "./app-scope.ts";
import { toAppOsPathSync } from "./app-workspace.fixture.ts";


function fileEditor(file: string) {
  const scope = appScope();
  const files = scope.get(UiEditorService);
  const document = files.getDocument(toAppOsPathSync(file));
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
