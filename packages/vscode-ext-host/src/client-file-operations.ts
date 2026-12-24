import type { ExplorerFileOperationEvent } from "@harness/ui-explorer";
import { osFsPathToUri } from "@harness/vscode-workspace-compat";
import type { WorkspaceExtensionHostClient } from "./client-session.ts";

export function emitExplorerFileOperation(
  { operation, owner }: ExplorerFileOperationEvent,
  hosts: ReadonlyMap<string, { readonly client: Pick<WorkspaceExtensionHostClient, "emit"> }>,
  defaultHarnessId?: string,
): void {
  const key = `workspace:${JSON.stringify([owner.workspaceId, owner.roots.map((root) => root.key)])}`;
  const host = hosts.get(key);
  if (!host) return;
  const uri = osFsPathToUri(operation.path, defaultHarnessId).toJSON();
  if (operation.type === "rename") {
    void host.client.emit("__ws.onDidRenameFiles", {
      files: [{ oldUri: osFsPathToUri(operation.oldPath, defaultHarnessId).toJSON(), newUri: uri }],
    });
  } else {
    void host.client.emit(
      operation.type === "create" ? "__ws.onDidCreateFiles" : "__ws.onDidDeleteFiles",
      {
        files: [uri],
      },
    );
  }
}
