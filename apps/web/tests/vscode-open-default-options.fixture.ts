import { appScope } from "./app-scope.ts";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
export function open(path: string, mode: string) {
  return appScope().get(ExtensionHostClientService).executeCommand("audit.openDefault", path, mode);
}
export function activePath() {
  return appScope().get(VscodeWindowCompatService).activeTextEditor.value?.document.fileName;
}
import { RpcClientService } from "@harness/rpc";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { UiWorkspaceService } from "@harness/ui-workspace";
export async function prepare(extensions: string, root: string) {
  const scope = appScope();
  await scope.get(UiWorkspaceService).openFolder(root);
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.scanExtensions({ extensionsDir: extensions });
  await scope.get(ExtensionHostClientService).refreshContributions();
}

export function openVirtual(mode: string) {
  return appScope().get(ExtensionHostClientService).executeCommand("audit.openVirtualDefault", mode);
}
export function activeUri() {
  return appScope().get(VscodeWindowCompatService).activeTextEditor.value?.document.uri.toString();
}
