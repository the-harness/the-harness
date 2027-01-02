import * as monaco from "monaco-editor";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { appScope } from "./app-scope.ts";

let provider: monaco.IDisposable | undefined;
let command: monaco.IDisposable | undefined;
let accepted = 0;
const errors: string[] = [];

export function hostReady(root: string) {
  const client = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: { isReady: boolean; topLevel: readonly string[] } } };
  };
  const host = client.active.value?.client;
  return !!host?.isReady && host.topLevel.length === 1 && host.topLevel[0] === root;
}

export function install() {
  command = monaco.editor.registerCommand("portable.completionAccepted", async () => {
    accepted++;
    try {
      await appScope().get(ExtensionHostClientService).executeCommand("portable.triggerSuggest");
    } catch (error) {
      errors.push(String(error));
    }
  });
  provider = monaco.languages.registerCompletionItemProvider(
    { scheme: "harness-editor", pattern: "**/completion.txt" },
    {
      provideCompletionItems(model, position) {
        const text = model.getValue();
        const property = text === "pro";
        return {
          suggestions: property || text === "property: " ? [{
            label: property ? "property" : "red",
            kind: monaco.languages.CompletionItemKind.Property,
            insertText: property ? "property: " : "red",
            range: new monaco.Range(1, property ? 1 : position.column, 1, position.column),
            command: property ? { id: "portable.completionAccepted", title: "Suggest property values" } : undefined,
          }] : [],
        };
      },
    },
  );
}

export function prepare() {
  const editor = monaco.editor.getEditors().find((editor) => editor.getDomNode()?.checkVisibility());
  if (!editor?.getModel()) throw new Error("No visible file editor");
  editor.updateOptions({ quickSuggestions: false, wordBasedSuggestions: "off" });
  editor.setPosition({ lineNumber: 1, column: editor.getModel()!.getLineMaxColumn(1) });
  editor.focus();
}

export function snapshot() {
  const editor = appScope().get(VscodeWindowCompatService).activeTextEditor.value;
  return { accepted, errors: [...errors], text: editor?.document.getText(), focused: editor?.isFocused };
}

export function dispose() {
  provider?.dispose();
  command?.dispose();
}
