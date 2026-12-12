import { UiWorkspaceService } from "@harness/ui-workspace";
import { UiSessionsService } from "@harness/ui-sessions";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { appScope } from "./app-scope.ts";

export function switchWorkspace(root: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService).createWorkspace({ folders: [root] });
  scope.get(UiSessionsService).newSession(workspace.id);
}

export function workspaceHostReady(root: string) {
  const client = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: { isReady: boolean; topLevel: readonly string[] } } };
  };
  const host = client.active.value?.client;
  return host?.isReady === true && host.topLevel.length === 1 && host.topLevel[0] === root;
}

export function command(id: string, ...args: unknown[]) {
  return appScope().get(ExtensionHostClientService).executeCommand(id, ...args);
}
