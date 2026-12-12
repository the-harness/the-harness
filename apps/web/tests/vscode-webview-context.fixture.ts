import { RpcClientService } from "@harness/rpc";
import { UiCommandsService } from "@harness/ui-commands";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";

import { appScope } from "./app-scope.ts";

const probeCommand = "harness.webviewContext.probe";

export async function start(root: string, extensionsDir: string) {
  const scope = appScope();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.scanExtensions({ extensionsDir });
  const workspaces = scope.get(UiWorkspaceService);
  const workspace = workspaces.createWorkspace({ folders: [root] });
  scope.get(UiSessionsService).newSession(workspace.id);
}

export function ready(): boolean {
  return appScope().get(UiCommandsService).has(probeCommand);
}

export function probe(action: string, title: string) {
  return appScope().get(UiCommandsService).execute(probeCommand, action, title);
}
