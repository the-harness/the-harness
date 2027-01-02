import * as monaco from "monaco-editor";
import { appScope } from "./app-scope.ts";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
export function state() {
  const editor = monaco.editor.getEditors().find((e) => e.getDomNode()?.checkVisibility() && e.getModel())!;
  const model = editor.getModel()!;
  return { text: model.getValue(), selection: model.getValueInRange(editor.getSelection()!), focused: editor.hasTextFocus(), ready: appScope().get(ExtensionHostClientService).active.value?.client.isReady };
}
export function select() {
  const editor = monaco.editor.getEditors().find((e) => e.getDomNode()?.checkVisibility() && e.getModel())!;
  editor.focus(); editor.setSelection(new monaco.Selection(1, 3, 1, 11));
}
export function readonly(value: boolean) {
  monaco.editor.getEditors().find((e) => e.getDomNode()?.checkVisibility() && e.getModel())!.updateOptions({readOnly:value});
}
export function command(command: string, ...args: unknown[]) {
  const svc=appScope().get(ExtensionHostClientService);
  return svc.rpc.executeCommand({sessionId:svc.active.value!.client.id,command,args});
}
