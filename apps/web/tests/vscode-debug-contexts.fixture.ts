import { brand } from "@harness/brand";
import { RpcClientService } from "@harness/rpc";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { createTestSession } from "./local-session-catalog.ts";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";

export async function create(root: string, name: string) {
  const scope = appScope();
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ name, folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
  return workspace.id;
}

export function select(id: string) {
  createTestSession(appScope(), brand<WorkspaceId>(id));
}

export function state() {
  const service = appScope().get(ExtensionHostClientService);
  return { debugType: service.getContext("debugType") ?? null, inDebugMode: service.getContext("inDebugMode") };
}

export function scan(extensionsDir: string) {
  const scope = appScope();
  return scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).scanExtensions({ extensionsDir }));
}
