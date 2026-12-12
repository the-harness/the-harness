import type { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import * as monaco from "monaco-editor";
import type { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";


function rpc(scope: Scope) {
  return scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
}

export async function scanAndOpen(root: string, extensionsDir: string, newWorkspace = false) {
  const scope = appScope();
  await rpc(scope).scanExtensions({ extensionsDir });
  const workspace = scope.get(UiWorkspaceService);
  if (newWorkspace) {
    const sessions = scope.get(UiSessionsService);
    while (!workspace.synced.value || !sessions.synced.value)
      await new Promise((resolve) => setTimeout(resolve, 20));
    const opened = workspace.createWorkspace({ folders: [root] });
    sessions.newSession(opened.id);
  } else {
    workspace.addRoot(root);
  }
}

export function activeHost(workspaceRoot?: string): string | undefined {
  const client = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: WorkspaceExtensionHostClient } };
  };
  const host = client.active.value?.client;
  if (!host?.isReady) return undefined;
  if (workspaceRoot && (host.topLevel.length !== 1 || host.topLevel[0] !== workspaceRoot))
    return undefined;
  return host.id;
}

export function execute(sessionId: string, command: string, args: unknown[]) {
  return rpc(appScope()).executeCommand({ sessionId, command, args });
}

export function removeExtension(extensionId: string) {
  return rpc(appScope()).removeExtension({ extensionId });
}

export function modelValue(uri: string): string | undefined {
  return monaco.editor.getModel(monaco.Uri.parse(uri))?.getValue();
}

export function modelLanguage(uri: string): string | undefined {
  return monaco.editor.getModel(monaco.Uri.parse(uri))?.getLanguageId();
}

export function gitRepositoryState(root: string) {
  const client = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: WorkspaceExtensionHostClient } };
  };
  const host = client.active.value?.client;
  const provider = [...(host?.scmProviders.values() ?? [])].find((provider) => provider.rootPath === root);
  return provider ? { root: provider.rootPath, groups: [...provider.groups].map(([id, group]) => ({
    id, paths: group.resources.map((resource) => typeof resource === "string" ? resource : resource.resourceUri.fsPath),
  })) } : undefined;
}
