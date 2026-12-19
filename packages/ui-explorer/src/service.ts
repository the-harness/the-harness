import { inject, optionalInject } from "@harness/di";
import type { OsFsPath } from "@harness/fs";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import {
  UiWorkspaceService,
  workspaceFolders,
  workspaceNodeId,
  type FileTreeState,
} from "@harness/ui-workspace";
import { reactive } from "vue";
import { createFileMenu } from "./menus.ts";

export class UiExplorerService {
  readonly shortcuts = optionalInject(UiKeybindingsService)?.use(
    "files",
    {
      rename: { label: "Rename", key: "F2", mac: "Enter" },
      delete: { label: "Delete", key: "Delete", mac: "mod+Backspace" },
    },
    { category: "Explorer" },
  );
  readonly fileMenu = createFileMenu(this.shortcuts);

  private readonly workspace = inject(UiWorkspaceService);
  private readonly sessions = optionalInject(UiSessionManagerService);
  private readonly secondarySidebar = optionalInject(UiSecondarySidebarService);
  private readonly treeStates = reactive(new Map<string, FileTreeState>());
  private readonly treeRoots = new Map<string, Set<string>>();

  getFileTreeState(contextId: string, roots: readonly OsFsPath[]): FileTreeState {
    let state = this.treeStates.get(contextId);
    if (!state) {
      state = reactive({
        expandedIds: roots.map((root) => workspaceNodeId(root, "")),
        selectedIds: [],
      });
      this.treeStates.set(contextId, state);
      this.treeRoots.set(contextId, new Set(roots.map((root) => root.key)));
    } else {
      const knownRoots = this.treeRoots.get(contextId)!;
      const addedRoots = roots.filter((root) => !knownRoots.has(root.key));
      if (addedRoots.length) {
        for (const root of addedRoots) knownRoots.add(root.key);
        state.expandedIds = [
          ...new Set([...state.expandedIds, ...addedRoots.map((root) => workspaceNodeId(root))]),
        ];
      }
    }
    return state;
  }

  async revealFile(target: OsFsPath): Promise<boolean> {
    const current = this.workspace.currentWorkspace.value;
    const roots = current ? workspaceFolders(current) : this.workspace.activeRoots.value;
    const sorted = [...roots].sort((a, b) => b.path.length - a.path.length);

    const root = sorted.find((candidate) => target.isWithin(candidate));
    const relativePath = root ? target.relativeTo(root) : undefined;
    if (!root || relativePath === undefined) return false;
    const segments = relativePath.split("/").filter(Boolean);
    if (segments.some((part) => part === "." || part === "..")) return false;

    const caseInsensitive = !target.path.startsWith("/");
    const normalizeSegment = (segment: string) =>
      caseInsensitive
        ? segment.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32))
        : segment;
    const contextId = current
      ? `workspace:${current.id}`
      : `session:${this.sessions?.current.value?.id ?? ""}`;
    const state = this.getFileTreeState(contextId, roots);
    const ancestors = [workspaceNodeId(root)];
    const directory = this.workspace.getRoot(root);
    const resolvedSegments: string[] = [];
    for (let index = 0; index < segments.length; index++) {
      const parent = resolvedSegments.join("/");
      const entries = await directory.loadDir(parent).catch(() => undefined);
      if (!entries) return false;
      const expected = normalizeSegment(segments[index]!);
      const entry = entries.entries.find((item) => normalizeSegment(item.name) === expected);
      if (!entry || (index < segments.length - 1 && entry.type !== "directory")) return false;
      resolvedSegments.push(entry.name);
      if (index < segments.length - 1) ancestors.push(workspaceNodeId(root, entry.relativePath));
    }
    const latestRoots = current ? workspaceFolders(current) : this.workspace.activeRoots.value;
    if (
      this.workspace.currentWorkspace.value !== current ||
      !latestRoots.some((candidate) => candidate.equals(root))
    ) {
      return false;
    }
    state.expandedIds = [...new Set([...state.expandedIds, ...ancestors])];
    state.selectedIds = [workspaceNodeId(root, resolvedSegments.join("/"))];
    this.secondarySidebar?.open("files");
    return true;
  }
}
