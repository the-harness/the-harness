import { RpcClientService } from "@harness/rpc";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import { createTestSession } from "./local-session-catalog.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function configure(root: string) {
  appScope().get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  const config = appScope().get(VscodeConfigService);
  config.set("git.branchPrefix", "audit/");
  config.set("git.branchValidationRegex", "^audit/[A-Za-z0-9_-]+$");
  config.set("git.branchRandomName.enable", true);
  config.set("git.branchRandomName.dictionary", ["adjectives", "animals", "numbers"]);
}

export async function newWorkspace(root: string): Promise<void> {
  const scope = appScope();
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
}

export async function scanExtensions(extensionsDir: string): Promise<void> {
  const scope = appScope();
  await scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).scanExtensions({ extensionsDir }));
}

export async function removeProbe(): Promise<boolean> {
  const scope = appScope();
  return scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).removeExtension({ extensionId: "harness.git-bundle-probe" }));
}
