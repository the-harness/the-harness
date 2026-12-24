import * as monaco from "monaco-editor";

function activeEditor() {
  const editor = monaco.editor.getEditors().find((editor) => editor.hasTextFocus());
  if (!editor?.getModel()) throw new Error("No focused FileEditorView");
  return editor;
}

export function setup(language: string, text: string) {
  const editor = activeEditor();
  const model = editor.getModel()!;
  monaco.editor.setModelLanguage(model, language);
  model.setValue(text);
  editor.setPosition({ lineNumber: 1, column: 1 });
  editor.focus();
}

export function text() {
  return activeEditor().getModel()!.getValue();
}

export function lateDefault(language: string) {
  monaco.languages.setLanguageConfiguration(language, {
    comments: { lineComment: "//" },
    autoClosingPairs: [{ open: "(", close: ")" }],
    surroundingPairs: [{ open: "(", close: ")" }],
  });
}
