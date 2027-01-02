import type { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { createTestSession } from "./local-session-catalog.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import * as monaco from "monaco-editor";
import { nextTick } from "vue";
import type { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";


function rpc(scope: Scope) {
  return scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
}

export async function scanAndOpen(root: string, extensionsDir: string, newWorkspace = false) {
  const scope = appScope();
  await rpc(scope).scanExtensions({ extensionsDir });
  const workspace = scope.get(UiWorkspaceManagerService);
  const sessions = scope.get(UiSessionManagerService);
  const digests = scope.get(UiSessionDigestService);
  while (!workspace.synced.value || !sessions.synced.value)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const scratch = scope.getOptional(UiScratchWorkspaceService);
  if (scratch && workspace.workspaces.value.length === 0) {
    await scratch.ensure();
    const deadline = Date.now() + 10_000;
    while (workspace.workspaces.value.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const sessionWorkspace = sessions.current.value
    ? workspace.getWorkspace(digests.workspaceId(sessions.current.value.id))
    : undefined;
  const targetWorkspace = sessionWorkspace ?? workspace.currentWorkspace.value;
  if (targetWorkspace && workspace.activeWorkspaceId.value !== targetWorkspace.id) {
    workspace.activeWorkspaceId.value = targetWorkspace.id;
  }
  const rootPath = await resolveAppOsPath(root);
  if (newWorkspace) {
    const opened = workspace.createWorkspace({ folders: [rootPath] });
    createTestSession(scope, opened.id);
  } else {
    workspace.openFolder(rootPath);
  }
  await nextTick();
}

export function activeHost(workspaceRoot?: string): string | undefined {
  const client = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: WorkspaceExtensionHostClient } };
  };
  const host = client.active.value?.client;
  if (!host?.isReady) return undefined;
  if (workspaceRoot && (host.topLevel.length !== 1 || host.topLevel[0]?.path !== workspaceRoot))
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
