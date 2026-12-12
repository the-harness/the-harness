import * as monaco from "monaco-editor";
import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";

export { openDocument, openWorkspace, prepareContributions } from "./vscode-builtin-languages.fixture.ts";

function activeEditor() {
  const editor = monaco.editor.getEditors().find((editor) => editor.hasTextFocus());
  if (!editor?.getModel()) throw new Error("No focused FileEditorView");
  return editor;
}

export function configureLinkedEditing(enabled?: boolean) {
  appScope().get(VscodeConfigService).set("editor.linkedEditing", enabled);
}

export function resetTags() {
  const editor = activeEditor();
  editor.getModel()!.setValue("<section>hello</section>");
  editor.setPosition({ lineNumber: 1, column: 5 });
  editor.focus();
}

export function linkedEditingState() {
  const editor = activeEditor();
  const model = editor.getModel()!;
  return {
    text: model.getValue(),
    enabled: editor.getOption(monaco.editor.EditorOption.linkedEditing),
    ranges: model.getAllDecorations()
      .filter((decoration) => decoration.options.className === "linked-editing-decoration")
      .map((decoration) => decoration.range),
  };
}
