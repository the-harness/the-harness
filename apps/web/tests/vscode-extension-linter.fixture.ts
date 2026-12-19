import * as monaco from "monaco-editor";

export function markers() {
  return monaco.editor.getModelMarkers({}).map(({ message, startLineNumber, startColumn }) => ({
    message, startLineNumber, startColumn,
  }));
}

export function position(lineNumber: number, column: number) {
  const editor = monaco.editor.getEditors().find((editor) => editor.getDomNode()?.checkVisibility());
  if (!editor) throw new Error("No visible file editor");
  editor.focus();
  editor.setPosition({ lineNumber, column });
}

export async function validate(expressions: string[]) {
  const { createMainThreadCommands } = await import("../../../packages/vscode-ext-host/src/main-thread/commands.ts");
  const { UiCommandsService } = await import("@harness/ui-commands");
  const { appScope } = await import("./app-scope.ts");
  return createMainThreadCommands(appScope().get(UiCommandsService)).execute("_validateWhenClauses", [expressions]);
}
