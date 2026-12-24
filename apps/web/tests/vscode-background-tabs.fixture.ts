import { RpcClientService } from "@harness/rpc";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { createTestSession } from "./local-session-catalog.ts";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import type { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function prepare(directory: string) {
  const scope = appScope();
  await scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).scanExtensions({ extensionsDir: directory }));
  await scope.get(ExtensionHostClientService).refreshContributions();
  const host = scope.get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: WorkspaceExtensionHostClient } };
  };
  const rootPath = await resolveAppOsPath(directory);
  const workspace = scope.get(UiWorkspaceManagerService).createWorkspace({ folders: [rootPath] });
  const conversationId = createTestSession(scope, workspace.id);
  const deadline = Date.now() + 30_000;
  while (!host.active.value?.client.isReady || host.active.value.client.topLevel[0]?.path !== directory) {
    if (Date.now() > deadline) throw new Error("Initial workspace extension host did not start");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  await scope.get(ExtensionHostClientService).executeCommand("audit.observeBackgroundTabs");
  return { sessionId: host.active.value!.client.id, conversationId };
}

export async function switchWorkspace(root: string) {
  const scope = appScope();
  const rootPath = await resolveAppOsPath(root);
  const workspace = scope.get(UiWorkspaceManagerService).createWorkspace({ folders: [rootPath] });
  const host = scope.get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: WorkspaceExtensionHostClient } };
  };
  const previousId = host.active.value?.client.id;
  createTestSession(scope, workspace.id);
  const deadline = Date.now() + 30_000;
  while (!host.active.value?.client.isReady || host.active.value.client.id === previousId || host.active.value.client.topLevel[0]?.path !== root) {
    if (Date.now() > deadline) throw new Error("Next workspace extension host did not start");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  await scope.get(ExtensionHostClientService).executeCommand("audit.observeBackgroundTabs");
}

export function restore(conversationId: string) {
  appScope().get(UiSessionManagerService).activeId.value = conversationId;
}

export function read(sessionId: string) {
  const scope = appScope();
  return scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).executeCommand({ sessionId, command: "audit.readBackgroundTabs", args: [] }));
}
