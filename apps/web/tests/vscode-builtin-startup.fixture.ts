import * as monaco from "monaco-editor";
import { RpcClientService } from "@harness/rpc";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";


export async function serverContributions() {
  const scope = appScope();
  return scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).getContributions({}));
}

export function contributionState() {
  const contributions = appScope().get(ExtensionHostClientService).activeContributions;
  return {
    grammar: contributions?.registeredGrammars.get("powershell"),
    theme: contributions?.themeName,
    snippets:
      contributions?.snippets.filter((snippet) => snippet.extensionId === "vscode.powershell")
        .length ?? 0,
  };
}

export async function openDocument(root: string, name: string) {
  const scope = appScope();
  scope.get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  await scope.get(VscodeWindowCompatService).showTextDocument(Uri.file(`${root}/${name}`));
}

export function editorState(path: string) {
  const active = appScope().get(VscodeWindowCompatService).activeTextEditor.value;
  const model =
    active?.document.fileName === path
      ? monaco.editor
          .getEditors()
          .find((editor) => editor.hasTextFocus())
          ?.getModel()
      : undefined;
  return {
    language: model?.getLanguageId(),
    tokens: model
      ? monaco.editor
          .tokenize(model.getValue(), model.getLanguageId())
          .flat()
          .map((token) => token.type)
      : [],
    text: model?.getValue(),
  };
}
