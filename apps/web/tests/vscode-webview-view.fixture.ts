import { RpcClientService } from "@harness/rpc";
import { UiCommandsService } from "@harness/ui-commands";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";

const command = "harness.webviewView.probe";

export async function start(root: string, extensionsDir: string): Promise<void> {
  const scope = appScope();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.scanExtensions({ extensionsDir });
  const workspace = scope.get(UiWorkspaceService).createWorkspace({ folders: [root] });
  scope.get(UiSessionsService).newSession(workspace.id);
}

export function ready(): boolean {
  return appScope().get(UiCommandsService).has(command);
}

export function probe(action: string) {
  return appScope().get(UiCommandsService).execute(command, action);
}

export function hideView(): void {
  appScope().get(UiWorkbenchService).hidePart("right");
}

export function closeView(): void {
  appScope().get(UiWorkbenchService).close("ext-view-container:explorer");
}
