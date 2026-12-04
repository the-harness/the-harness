import { UiCommandsService } from "@harness/ui-commands";
import { UiEditorService } from "@harness/ui-editor";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

function state() {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  const current = workspace.currentWorkspace.value!;
  return workspace.getFileTreeState(`workspace:${current.id}`, current.folders);
}

export function collapse() {
  state().expandedIds = [];
  state().selectedIds = [];
  appScope().get(UiWorkbenchService).close("files");
}

export function reveal(path: string) {
  return appScope().get(UiCommandsService).execute("files.reveal", path);
}

export function snapshot() {
  const scope = appScope();
  return {
    tree: { ...state() },
    business: {
      documents: [...scope.get(UiEditorService).documents.values()],
      tabs: [...scope.get(UiTabsService).tabs.keys()],
      workspaces: scope.get(UiWorkspaceService).workspaces.value,
      sessions: scope.get(UiSessionsService).sessions.value,
      storage: Object.fromEntries(Object.keys(localStorage)
        .filter((key) => !key.endsWith(":core:ui-workbench:secondary-sidebar"))
        .map((key) => [key, localStorage.getItem(key)])),
    },
  };
}
