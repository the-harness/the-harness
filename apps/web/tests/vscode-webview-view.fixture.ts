import { RpcClientService } from "@harness/rpc";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiCommandsService } from "@harness/ui-commands";
import { createTestSession } from "./local-session-catalog.ts";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

const command = "harness.webviewView.probe";

export async function start(
  root: string,
  extensionsDir: string,
): Promise<{ workspaceId: string; sessionId: string }> {
  const scope = appScope();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.scanExtensions({ extensionsDir });
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ folders: [await resolveAppOsPath(root)] });
  const sessionId = createTestSession(scope, workspace.id);
  return { workspaceId: workspace.id, sessionId };
}

export async function cleanup(
  extensionId: string,
  state?: { workspaceId: string; sessionId: string },
): Promise<void> {
  const scope = appScope();
  if (state) {
    scope.get(UiSessionManagerService).remove(state.sessionId as never);
    scope.get(UiWorkspaceManagerService).removeWorkspace(state.workspaceId as never);
  }
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.removeExtension({ extensionId });
}

export function ready(name = command): boolean {
  return appScope().get(UiCommandsService).has(name);
}

export function probe(action: string, name = command) {
  return appScope().get(UiCommandsService).execute(name, action);
}

export function hideView(): void {
  appScope().get(UiSecondarySidebarService).hide();
}

export function closeView(): void {
  appScope().get(UiSecondarySidebarService).close("ext-view-container:explorer");
}

export function openSecondaryPanel(id: string): void {
  appScope().get(UiSecondarySidebarService).open(id);
}

export function activeSecondaryPanel(): string | undefined {
  return appScope().get(UiSecondarySidebarService).active.value;
}
