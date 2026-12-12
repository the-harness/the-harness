import { RpcClientService } from "@harness/rpc";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";

export async function readChatOnlyTabs(extensionsDir: string) {
  const scope = appScope();
  await scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).scanExtensions({ extensionsDir }));
  const host = scope.get(ExtensionHostClientService);
  await host.refreshContributions();
  return host.executeCommand("audit.chatTabs");
}
