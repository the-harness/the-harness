import { brand } from "@harness/brand";
import { RpcClientService } from "@harness/rpc";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";
import { UiWorkspaceService, type WorkspaceId } from "@harness/ui-workspace";
import { UiSessionsService } from "@harness/ui-sessions";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";

export function create(root: string, name: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService).createWorkspace({ name, folders: [root] });
  scope.get(UiSessionsService).newSession(workspace.id);
  return workspace.id;
}

export function select(id: string) {
  appScope().get(UiSessionsService).newSession(brand<WorkspaceId>(id));
}

export function state() {
  const service = appScope().get(ExtensionHostClientService);
  return { debugType: service.getContext("debugType") ?? null, inDebugMode: service.getContext("inDebugMode") };
}

export function scan(extensionsDir: string) {
  const scope = appScope();
  return scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).scanExtensions({ extensionsDir }));
}
