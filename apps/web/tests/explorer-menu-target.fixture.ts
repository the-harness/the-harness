import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";
import { launchSession } from "./workbench-workspace.fixture.ts";

export { removeFileWorkspace as remove } from "./workbench-workspace.fixture.ts";

export function customizeShortcuts() {
  const bindings = appScope().get(UiKeybindingsService);
  bindings.rebind("files.rename", "ctrl+F2");
  bindings.disable("files.delete");
}

export async function create(root: string) {
  const workspace = appScope().get(UiWorkspaceManagerService);
  const sessions = appScope().get(UiSessionManagerService);
  while (!workspace.synced.value || !sessions.synced.value)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const rootPath = await resolveAppOsPath(root);
  const previousWorkspaceId = workspace.activeWorkspaceId.value;
  const created = workspace.createWorkspace({ name: "Action target review", folders: [rootPath] });
  await launchSession({ prompt: "", workspaceId: created.id });
  workspace.scope(created.id).get(UiSecondarySidebarService).open("files");
  return { workspaceId: created.id, previousWorkspaceId };
}

export async function refresh(root: string) {
  await appScope().get(UiWorkspaceManagerService).getRoot(await resolveAppOsPath(root)).loadDir("", true);
}
