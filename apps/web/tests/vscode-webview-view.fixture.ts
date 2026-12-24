import { RpcClientService } from "@harness/rpc";
import { UiCommandsService } from "@harness/ui-commands";
import { createTestSession } from "./local-session-catalog.ts";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

const command = "harness.webviewView.probe";

export async function start(root: string, extensionsDir: string): Promise<void> {
  const scope = appScope();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.scanExtensions({ extensionsDir });
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
}

export function ready(): boolean {
  return appScope().get(UiCommandsService).has(command);
}

export function probe(action: string) {
  return appScope().get(UiCommandsService).execute(command, action);
}

export function hideView(): void {
  appScope().get(UiSecondarySidebarService).hide();
}

export function closeView(): void {
  appScope().get(UiSecondarySidebarService).close("ext-view-container:explorer");
}
