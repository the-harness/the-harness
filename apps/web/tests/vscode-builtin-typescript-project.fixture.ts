import * as monaco from "monaco-editor";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function openProject(root: string) {
  const scope = appScope();
  scope.get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  await scope.get(VscodeWindowCompatService).showTextDocument(Uri.file(`${root}/main.ts`));
}

export function editorState() {
  const window = appScope().get(VscodeWindowCompatService);
  const client = appScope().get(ExtensionHostClientService);
  return {
    language: window.activeTextEditor.value?.document.languageId,
    editorLangId: client.getContext("editorLangId"),
    isManagedFile: client.getContext("typescript.isManagedFile"),
    activeEditor: client.getContext("activeEditor"),
    file: window.activeTextEditor.value?.document.fileName,
    viewColumn: window.activeTextEditor.value?.viewColumn,
    models: monaco.editor.getModels().map((model) => ({ text: model.getValue() })),
  };
}
