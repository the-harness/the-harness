import { inject } from "@harness/di";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService, workspaceNodeId } from "@harness/ui-workspace";

export class UiExplorerService {
  private readonly workspace = inject(UiWorkspaceService);
  private readonly sessions = inject(UiSessionsService);
  private readonly workbench = inject(UiWorkbenchService);

  async revealFile(path: string): Promise<boolean> {
    const current = this.workspace.currentWorkspace.value;
    const roots = current?.folders ?? this.workspace.activeRoots.value;
    const root = [...roots].sort((a, b) => b.length - a.length).find((root) => {
      const base = root.replace(/\/+$/, "");
      return path === root || path.startsWith(`${base}/`);
    });
    if (!root) return false;
    const relativePath = path.slice(root.replace(/\/+$/, "").length + 1);
    const segments = relativePath.split("/").filter(Boolean);
    if (segments.some((part) => part === "." || part === "..")) return false;
    const contextId = current
      ? `workspace:${current.id}`
      : `session:${this.sessions.current.value?.id ?? ""}`;
    const state = this.workspace.getFileTreeState(contextId, roots);
    const ancestors = [workspaceNodeId(root)];
    const directory = this.workspace.getRoot(root);
    for (let index = 0; index < segments.length; index++) {
      const parent = segments.slice(0, index).join("/");
      const entries = await directory.loadDir(parent).catch(() => undefined);
      if (!entries) return false;
      const entry = entries.entries.find((entry) => entry.name === segments[index]);
      if (!entry || (index < segments.length - 1 && entry.type !== "directory")) return false;
      if (index < segments.length - 1) ancestors.push(workspaceNodeId(root, entry.relativePath));
    }
    if (this.workspace.currentWorkspace.value !== current ||
      !(current?.folders ?? this.workspace.activeRoots.value).includes(root)) return false;
    state.expandedIds = [...new Set([...state.expandedIds, ...ancestors])];
    state.selectedIds = [workspaceNodeId(root, relativePath)];
    this.workbench.open("files");
    return true;
  }
}
