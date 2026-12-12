import { appScope } from "./app-scope.ts";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiCommandsService } from "@harness/ui-commands";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
export async function prepare(root: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  while (!workspace.synced.value || !scope.get(UiSessionsService).synced.value)
    await new Promise((resolve) => setTimeout(resolve, 20));
  workspace.openFolder(root);
}
export function state() {
  const scope = appScope();
  const window = scope.get(VscodeWindowCompatService);
  const host = scope.get(ExtensionHostClientService);
  return {
    ready: host.active.value?.client.isReady,
    hostId: host.active.value?.client.id,
    registered: scope.get(UiCommandsService).has("markdown.showLockedPreviewToSide"),
    path: window.activeTextEditor.value?.document.fileName,
    activeWebviewPanelId: host.getContext("activeWebviewPanelId"),
    groups: window.tabGroupsSnapshot.value.groups,
    editors: window.visibleTextEditors.value.map((editor) => ({ path: editor.document.fileName, column: editor.viewColumn })),
  };
}
