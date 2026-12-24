import { inject, onServiceInit, optionalInject } from "@harness/di";
import type { OsFsPath } from "@harness/fs";
import { HookSlot } from "@harness/hooks";
import type { KeybindingHandle } from "@harness/ui-keybindings";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import {
  UiWorkspaceService,
  workspaceNodeId,
  type FileTreeState,
} from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { reactive, watch } from "vue";
import { createFileMenu } from "./menus.ts";

export type ExplorerFileOperation =
  | { readonly type: "create" | "delete"; readonly path: OsFsPath }
  | { readonly type: "rename"; readonly oldPath: OsFsPath; readonly path: OsFsPath };

export interface ExplorerFileOperationEvent {
  readonly operation: ExplorerFileOperation;
  readonly owner: { readonly workspaceId: WorkspaceId; readonly roots: readonly OsFsPath[] };
}

type ExplorerShortcuts = Readonly<Record<"openToSide" | "rename" | "delete", KeybindingHandle>>;

export class UiExplorerService {
  readonly hooks = {
    fileOperation: new HookSlot<ExplorerFileOperationEvent>(),
  };
  readonly shortcuts: ExplorerShortcuts | undefined;
  readonly fileMenu;
  readonly treeState: FileTreeState = reactive({ expandedIds: [], selectedIds: [] });

  private readonly workspace = inject(UiWorkspaceService);
  private readonly secondarySidebar = optionalInject(UiSecondarySidebarService);

  constructor(shortcuts?: ExplorerShortcuts) {
    this.shortcuts = shortcuts;
    this.fileMenu = createFileMenu(shortcuts);
    onServiceInit(() => {
      watch(this.workspace.roots, (roots, previous) => {
        const known = new Set(previous?.map((root) => root.key));
        const added = roots.filter((root) => !known.has(root.key));
        if (added.length) {
          const expanded = new Set(this.treeState.expandedIds);
          for (const root of added) expanded.add(workspaceNodeId(root));
          this.treeState.expandedIds = [...expanded];
        }
      }, { immediate: true });
    });
  }

  captureFileOperation(): (operation: ExplorerFileOperation) => void {
    const owner = { workspaceId: this.workspace.id, roots: [...this.workspace.roots.value] };
    return (operation) => {
      this.hooks.fileOperation.run({ operation, owner }, () => undefined);
    };
  }

  async revealFile(target: OsFsPath): Promise<boolean> {
    const current = this.workspace.workspace.value;
    const roots = this.workspace.roots.value;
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
    if (
      this.workspace.workspace.value !== current ||
      !this.workspace.roots.value.some((candidate) => candidate.equals(root))
    ) {
      return false;
    }
    this.treeState.expandedIds = [...new Set([...this.treeState.expandedIds, ...ancestors])];
    this.treeState.selectedIds = [workspaceNodeId(root, resolvedSegments.join("/"))];
    this.secondarySidebar?.open("files");
    return true;
  }
}
