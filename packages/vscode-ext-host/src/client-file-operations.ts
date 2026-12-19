import type { UiWorkspaceService } from "@harness/ui-workspace";
import { osFsPathToUri } from "@harness/vscode-workspace-compat";
import type { WorkspaceExtensionHostClient } from "./client-session.ts";

export function subscribeFileOperations(
  workspace: UiWorkspaceService,
  hosts: ReadonlyMap<string, { readonly client: Pick<WorkspaceExtensionHostClient, "emit"> }>,
  defaultHarnessId?: () => string | undefined,
): () => void {
  return workspace.onFileOperation((operation, owner) => {
    const key = `workspace:${JSON.stringify([owner.workspaceId, owner.roots.map((root) => root.key)])}`;
    const host = hosts.get(key);
    if (!host) return;
    const defaultId = defaultHarnessId?.();
    const uri = osFsPathToUri(operation.path, defaultId).toJSON();
    if (operation.type === "rename") {
      void host.client.emit("__ws.onDidRenameFiles", {
        files: [{ oldUri: osFsPathToUri(operation.oldPath, defaultId).toJSON(), newUri: uri }],
      });
    } else {
      void host.client.emit(
        operation.type === "create" ? "__ws.onDidCreateFiles" : "__ws.onDidDeleteFiles",
        {
          files: [uri],
        },
      );
    }
  });
}
