import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function openWorkspace(root: string): Promise<void> {
  const scope = appScope();
  scope.get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
}

export function extHostState(): { id?: string; ready: boolean } {
  const host = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: { id: string; isReady: boolean } } };
  };
  const client = host.active.value?.client;
  return {
    id: client?.id,
    ready: client?.isReady ?? false,
  };
}
