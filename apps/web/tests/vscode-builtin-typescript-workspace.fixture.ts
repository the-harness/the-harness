import type { OsFsPath } from "@harness/fs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { createTestSession } from "./local-session-catalog.ts";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function switchWorkspace(root: string) {
  const scope = appScope();
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
}

export function workspaceHostReady(root: string) {
  const client = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: { isReady: boolean; topLevel: readonly OsFsPath[] } } };
  };
  const host = client.active.value?.client;
  return host?.isReady === true && host.topLevel.length === 1 && host.topLevel[0]?.path === root;
}

export function command(id: string, ...args: unknown[]) {
  return appScope().get(ExtensionHostClientService).executeCommand(id, ...args);
}
