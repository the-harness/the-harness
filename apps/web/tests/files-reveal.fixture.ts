import { UiCommandsService } from "@harness/ui-commands";
import { UiEditorService } from "@harness/ui-editor";
import { UiExplorerService } from "@harness/ui-explorer";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiTabsService } from "@harness/ui-tabs";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

function workspaceScope() {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceManagerService);
  const current = workspace.currentWorkspace.value!;
  return workspace.scope(current.id);
}

export function collapse() {
  const scope = workspaceScope();
  const state = scope.get(UiExplorerService).treeState;
  state.expandedIds = [];
  state.selectedIds = [];
  scope.get(UiSecondarySidebarService).close("files");
}

export async function reveal(path: string) {
  return appScope().get(UiCommandsService).execute("files.reveal", await resolveAppOsPath(path));
}

export function snapshot() {
  const scope = appScope();
  return {
    tree: { ...workspaceScope().get(UiExplorerService).treeState },
    business: {
      documents: [...scope.get(UiEditorService).documents.values()],
      tabs: [...scope.get(UiTabsService).tabs.keys()],
      workspaces: scope.get(UiWorkspaceManagerService).workspaces.value,
      sessions: scope.get(UiSessionManagerService).sessions.value,
      storage: Object.fromEntries(Object.keys(localStorage)
        .filter((key) =>
          key !== "harness.layout.v2" &&
          !key.endsWith(":core:ui-secondary-sidebar") &&
          !key.endsWith(":core:ui-workbench:parts"),
        )
        .map((key) => [key, localStorage.getItem(key)])),
    },
  };
}
