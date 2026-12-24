import { RpcClientService } from "@harness/rpc";
import { UiCommandsService } from "@harness/ui-commands";
import { createTestSession } from "./local-session-catalog.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";

import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

const probeCommand = "harness.webviewContext.probe";

export async function start(root: string, extensionsDir: string) {
  const scope = appScope();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.scanExtensions({ extensionsDir });
  const workspaces = scope.get(UiWorkspaceManagerService);
  const workspace = workspaces.createWorkspace({ folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
}

export function ready(): boolean {
  return appScope().get(UiCommandsService).has(probeCommand);
}

export function probe(action: string, title: string) {
  return appScope().get(UiCommandsService).execute(probeCommand, action, title);
}
