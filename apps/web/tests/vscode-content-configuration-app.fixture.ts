import * as monaco from "monaco-editor";
import { RpcClientService } from "@harness/rpc";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiEditorService } from "@harness/ui-editor";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath, toAppOsPathSync } from "./app-workspace.fixture.ts";


let vscodeConfig: VscodeConfigService | undefined;
function appConfig(): VscodeConfigService {
  const scope = appScope();
  return (vscodeConfig ??= scope.get(VscodeConfigService));
}

export async function load(directory: string, root: string) {
  const scope = appScope();
  await scope.run(() =>
    scope
      .get(RpcClientService)
      .use(ExtHostRpcContract)
      .scanExtensions({ extensionsDir: directory }),
  );
  scope.get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  await scope.get(ExtensionHostClientService).refreshContributions();
}

export async function open(path: string) {
  await appScope().get(VscodeWindowCompatService).showTextDocument(Uri.file(path));
}

export function snapshot(path: string) {
  const active = appScope().get(VscodeWindowCompatService).activeTextEditor.value;
  const editor =
    active?.document.fileName === path
      ? monaco.editor.getEditors().find((editor) => editor.hasTextFocus())
      : undefined;
  const model = editor?.getModel();
  const document = appScope().get(UiEditorService).getDocument(toAppOsPathSync(path));
  return {
    language: model?.getLanguageId(),
    text: model?.getValue(),
    insertSpaces: model?.getOptions().insertSpaces,
    tabSize: model?.getOptions().tabSize,
    wordWrap: editor?.getOption(monaco.editor.EditorOption.wordWrap),
    wrapping: editor?.getOption(monaco.editor.EditorOption.wrappingInfo),
    savedContent: document?.savedContent,
    dirty: document?.content !== document?.savedContent,
  };
}

export function overrideGo() {
  appConfig().set("[go]", { "editor.insertSpaces": true, "editor.tabSize": 4 });
}

export function overrideEol() {
  appConfig().set("[shellscript]", { "files.eol": "\r\n" });
}
