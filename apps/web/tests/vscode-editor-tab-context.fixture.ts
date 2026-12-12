import { appScope } from "./app-scope.ts";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiTabsService } from "@harness/ui-workbench";
import { FileEditorTabDescriptor, UiEditorService } from "@harness/ui-editor";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
export async function prepare(root: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  while (!workspace.synced.value || !scope.get(UiSessionsService).synced.value)
    await new Promise((resolve) => setTimeout(resolve, 20));
  workspace.openFolder(root);
}
export function state(path?: string) {
  const scope = appScope();
  const window = scope.get(VscodeWindowCompatService);
  const tabs = scope.get(UiTabsService);
  const editor = scope.get(UiEditorService);
  const tab = [...tabs.tabs.values()].find((tab) => tab.descriptor instanceof FileEditorTabDescriptor &&
    editor.getDocumentById(tab.descriptor.documentId)?.path === path);
  return {
    ready: scope.get(ExtensionHostClientService).active.value?.client.isReady,
    path: window.activeTextEditor.value?.document.fileName,
    selection: window.activeTextEditor.value?.selection,
    menu: tab ? tabs.menu.resolve({ tabId: tab.tabId }).flatMap((group) => group.items.map(({ item }) => item.id)) : [],
  };
}
