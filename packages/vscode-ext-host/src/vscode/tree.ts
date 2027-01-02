import type { TreeExpansionChange } from "../main-thread/tree.ts";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Command, TreeItem } from "@harness/vscode-types";
import type { TreeRevealOptions } from "../tree-reveal.ts";
import type { ExtHostBridge } from "./bridge.ts";
import { findContainingUri, isWorkspaceFileScheme, relativeUriPath } from "../workspace-uri.ts";
import { EventEmitter, TreeItemCheckboxState, Uri } from "./types.ts";
import {
  readTreeCheckboxState,
  writeTreeCheckboxState,
  type TreeCheckboxChange,
} from "../tree-checkbox.ts";

export interface TreeDataProvider<T = unknown> {
  onDidChangeTreeData?: (listener: (e?: T) => void) => { dispose(): void };
  getTreeItem(element: T): unknown | Promise<unknown>;
  getChildren(element?: T): T[] | Promise<T[] | undefined> | undefined;
  getParent?(element: T): T | null | undefined | PromiseLike<T | null | undefined>;
}

function treeItemLabel(item: TreeItem | undefined): string {
  return (
    (typeof item?.label === "string" ? item.label : item?.label?.label) ||
    item?.resourceUri?.path?.split("/").at(-1) ||
    ""
  );
}

async function treeItemIcon(icon: TreeItem["iconPath"]) {
  if (!icon) return undefined;
  if (typeof icon === "object" && "id" in icon)
    return { id: icon.id, color: icon.color?.id };
  async function image(value: Uri | string): Promise<string | undefined> {
    const uri = typeof value === "string"
      ? /^[a-z][a-z0-9+.-]*:/i.test(value) ? Uri.parse(value) : Uri.file(value)
      : value;
    if (uri.scheme !== "file") return uri.toString();
    const types: Record<string, string> = {
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".gif": "image/gif",
      ".webp": "image/webp",
      ".ico": "image/x-icon",
    };
    const mime = types[extname(uri.fsPath).toLowerCase()];
    if (!mime) return undefined;
    try {
      return `data:${mime};base64,${(await readFile(uri.fsPath)).toString("base64")}`;
    } catch {
      return undefined;
    }
  }
  if (typeof icon === "object" && "light" in icon) {
    const [light, dark] = await Promise.all([image(icon.light), image(icon.dark)]);
    return { light: light ?? dark, dark: dark ?? light };
  }
  const source = await image(icon);
  return source ? { light: source, dark: source } : undefined;
}

export function createTreeApi(bridge: ExtHostBridge) {
  const registerTreeDataProvider = <T>(
    viewId: string,
    provider: TreeDataProvider<T>,
    options?: {
      onExpansionChange?(element: T, expanded: boolean): void;
      canSelectMany?: boolean;
      manageCheckboxStateManually?: boolean;
      onCheckboxChange?(items: [T, TreeItemCheckboxState][]): void;
      onSelectionChange?(selection: readonly T[]): void;
      onVisibilityChange?(visible: boolean): void;
    },
  ) => {
    const cmd = `__tree.getChildren.${viewId}`;
    if (bridge.commandHandlers.has(cmd))
      throw new Error(`Tree data provider for ${viewId} is already registered`);
    const nodes = new Map<
      string,
      { element: T; item?: TreeItem; parentId?: string; command?: Command; revision: number }
    >();
    const branches = new Map<string | undefined, readonly string[]>();
    const requests = new Map<string | undefined, symbol>();
    const viewKey = JSON.stringify([viewId, crypto.randomUUID()]);
    let revision = 0;
    let disposed = false;
    let selectionIds: string[] = [];
    const executeCommand = `__tree.execute.${viewId}`;
    const expansionCommand = `__tree.expansion.${viewId}`;
    const checkboxCommand = `__tree.checkbox.${viewId}`;
    const selectionCommand = `__tree.selection.${viewId}`;
    const focusCommand = `${viewId}.focus`;
    const locateCommand = `__tree.locate.${viewId}`;
    const reveals = new Map<string, { path: T[]; revision: number }>();

    const explicitId = (id: string) => `${viewKey}:id:${JSON.stringify(id)}`;

    function description(item: TreeItem | undefined): string | undefined {
      if (typeof item?.description === "string") return item.description;
      const resource = item?.resourceUri;
      if (item?.description !== true || !resource) return undefined;
      const directory = resource.path.slice(0, resource.path.lastIndexOf("/"));
      const dirUri = resource.with({ path: directory || "/" });
      const root = isWorkspaceFileScheme(resource.scheme)
        ? findContainingUri(bridge.getWorkspaceRoots(), dirUri)
        : undefined;
      return root ? (relativeUriPath(root, dirUri) ?? "") : directory;
    }

    function getSelection(): readonly T[] {
      return selectionIds.flatMap((id) => {
        const node = nodes.get(id);
        return node ? [node.element] : [];
      });
    }

    bridge.commandHandlers.set(expansionCommand, (raw) => {
      if (!Array.isArray(raw)) return;
      for (const { id, expanded } of raw as TreeExpansionChange[]) {
        const node = nodes.get(id);
        if (node && typeof expanded === "boolean" && (node.item?.collapsibleState ?? 0) > 0) {
          options?.onExpansionChange?.(node.element, expanded);
        }
      }
    });

    function setSelection(ids: string[]): void {
      if (ids.length === selectionIds.length && ids.every((id, i) => id === selectionIds[i]))
        return;
      selectionIds = ids;
      options?.onSelectionChange?.(getSelection());
    }
    function forgetNode(id: string, parentId?: string): void {
      const node = nodes.get(id);
      if (!node || node.parentId !== parentId) return;
      nodes.delete(id);
      forgetChildren(id);
    }

    function forgetChildren(id: string): void {
      const children = branches.get(id) ?? [];
      branches.delete(id);
      requests.delete(id);
      for (const child of children) forgetNode(child, id);
    }

    const checkboxState = (id: string) => readTreeCheckboxState(nodes.get(id)?.item);
    const childIds = (parentId: string) =>
      (branches.get(parentId) ?? []).filter((id) => nodes.get(id)?.parentId === parentId);

    function updateCheckbox(id: string, state: TreeItemCheckboxState, changes: TreeCheckboxChange[]) {
      const item = nodes.get(id)?.item;
      if (!item || !writeTreeCheckboxState(item, state)) return false;
      changes.push({ id, state });
      return true;
    }

    function emitCheckboxChanges(changes: readonly TreeCheckboxChange[]) {
      if (!options?.onCheckboxChange) return;
      const items: [T, TreeItemCheckboxState][] = [];
      for (const { id, state } of changes) {
        const node = nodes.get(id);
        if (node) items.push([node.element, state]);
      }
      if (items.length) options.onCheckboxChange(items);
    }

    function updateChildCheckboxes(
      parentId: string,
      state: TreeItemCheckboxState,
      changes: TreeCheckboxChange[],
    ) {
      for (const id of childIds(parentId)) {
        if (updateCheckbox(id, state, changes)) updateChildCheckboxes(id, state, changes);
      }
    }

    function updateParentCheckboxes(id: string, changes: TreeCheckboxChange[]) {
      for (let parentId = nodes.get(id)?.parentId; parentId !== undefined; ) {
        const children = childIds(parentId).map(checkboxState).filter((state) => state !== undefined);
        if (!children.length) return;
        const state = children.every((child) => child === TreeItemCheckboxState.Checked)
          ? TreeItemCheckboxState.Checked
          : TreeItemCheckboxState.Unchecked;
        if (!updateCheckbox(parentId, state, changes)) return;
        parentId = nodes.get(parentId)?.parentId;
      }
    }

    bridge.commandHandlers.set(focusCommand, () => bridge.callMain("tree.focus", viewId));
    void bridge.callMain("commands.register", focusCommand);
    bridge.commandHandlers.set(executeCommand, (id, commandName) => {
      const node = nodes.get(String(id));
      if (!node) return undefined;
      if (typeof commandName === "string") {
        const callback = bridge.commandHandlers.get(commandName);
        return callback
          ? callback(node.element)
          : bridge.callMain("commands.execute", commandName, node.element);
      }
      const command = node.command;
      if (!command) return undefined;
      const callback = bridge.commandHandlers.get(command.command);
      return callback
        ? callback(...(command.arguments ?? []))
        : bridge.callMain("commands.execute", command.command, ...(command.arguments ?? []));
    });
    void bridge.callMain("commands.register", executeCommand);
    bridge.commandHandlers.set(checkboxCommand, (rawChanges) => {
      const requested = rawChanges as readonly TreeCheckboxChange[];
      if (requested.some(({ state }) => state !== 0 && state !== 1))
        throw new TypeError("Invalid checkbox state");
      const changes: TreeCheckboxChange[] = [];
      for (const { id, state } of requested) {
        if (!updateCheckbox(id, state, changes)) continue;
        if (!options?.manageCheckboxStateManually) {
          updateChildCheckboxes(id, state, changes);
          updateParentCheckboxes(id, changes);
        }
      }
      emitCheckboxChanges(changes);
      return changes;
    });
    const visibilityCommand = `__tree.visibility.${viewId}`;
    bridge.commandHandlers.set(visibilityCommand, (visible) => {
      if (typeof visible === "boolean") options?.onVisibilityChange?.(visible);
    });
    bridge.commandHandlers.set(selectionCommand, (ids) => {
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !nodes.has(id)))
        return false;
      setSelection(options?.canSelectMany ? [...new Set<string>(ids)] : ids.slice(0, 1));
      return true;
    });

    bridge.commandHandlers.set(locateCommand, async (requestId, index, parent) => {
      const request = reveals.get(String(requestId));
      if (!request || request.revision !== revision || typeof index !== "number") return;
      if (index < 0 || index >= request.path.length || !Number.isInteger(index)) return;
      const element = request.path[index]!;
      const parentId = typeof parent === "string" ? parent : undefined;
      const ids = branches.get(parentId) ?? [];
      const exact = ids.find((id) => Object.is(nodes.get(id)?.element, element));
      if (exact) return exact;

      const item = (await provider.getTreeItem(element)) as TreeItem | undefined;
      if (reveals.get(String(requestId)) !== request || branches.get(parentId) !== ids) return;
      if (request.revision !== revision) return;
      if (item?.id !== undefined) {
        const id = explicitId(item.id);
        return ids.includes(id) ? id : undefined;
      }
      const prefix = `${parentId ?? viewKey}:child:${JSON.stringify(treeItemLabel(item))}:`;
      const matching = ids.filter((id) => id.startsWith(prefix));
      if (matching.length === 1) return matching[0];
    });

    async function reveal(element: T, options?: TreeRevealOptions): Promise<void> {
      if (disposed) return;
      if (typeof provider.getParent !== "function") {
        throw new Error("TreeDataProvider.getParent must be implemented to reveal a tree item");
      }
      const path: T[] = [];
      const seen = new Set<T>();
      const startRevision = revision;
      for (let current: T | null | undefined = element; current != null; ) {
        if (seen.has(current)) throw new Error("TreeDataProvider.getParent returned a cycle");
        seen.add(current);
        path.push(current);
        current = await provider.getParent(current);
        if (disposed || revision !== startRevision) return;
      }
      const requestId = crypto.randomUUID();
      reveals.set(requestId, { path: path.reverse(), revision: startRevision });
      const expand = options?.expand;
      try {
        await bridge.callMain("tree.reveal", viewId, {
          requestId,
          length: path.length,
          revision: startRevision,
          select: options?.select ?? true,
          focus: options?.focus ?? false,
          expand: expand === true ? 1 : typeof expand === "number" ? Math.min(3, expand) : 0,
        });
      } finally {
        reveals.delete(requestId);
      }
    }

    bridge.commandHandlers.set(cmd, async (elementId?: unknown) => {
      const parentId = typeof elementId === "string" ? elementId : undefined;
      const parent = parentId === undefined ? undefined : nodes.get(parentId);
      if (parentId !== undefined && !parent) return [];

      const request = Symbol();
      requests.set(parentId, request);
      try {
        const children = (await provider.getChildren(parent?.element)) ?? [];
        const items = await Promise.all(
          children.map(async (element) => ({
            element,
            item: (await provider.getTreeItem(element)) as TreeItem | undefined,
          })),
        );
        const icons = await Promise.all(items.map(({ item }) => treeItemIcon(item?.iconPath)));
        if (
          requests.get(parentId) !== request ||
          (parentId !== undefined && nodes.get(parentId) !== parent)
        )
          return null;

        const ancestors = new Set<string>();
        for (let id = parentId; id !== undefined; id = nodes.get(id)?.parentId) ancestors.add(id);
        const labelCounts = new Map<string, number>();
        const ids = new Set<string>();
        const entries = items.map(({ element, item }) => {
          const resourceUri = item?.resourceUri;
          const label = treeItemLabel(item);
          const occurrence = (labelCounts.get(label) ?? 0) + 1;
          labelCounts.set(label, occurrence);
          const id =
            item?.id === undefined
              ? `${parentId ?? viewKey}:child:${JSON.stringify(label)}:${occurrence}`
              : explicitId(item.id);
          const existing = nodes.get(id);
          if (
            ids.has(id) ||
            ancestors.has(id) ||
            (existing && existing.revision === revision && existing.parentId !== parentId)
          )
            throw new Error(`Duplicate tree item ID in ${viewId}: ${item?.id ?? label}`);
          ids.add(id);
          return { id, label, element, item, resourceUri };
        });
        for (const id of branches.get(parentId) ?? []) if (!ids.has(id)) forgetNode(id, parentId);
        branches.set(parentId, [...ids]);
        const inheritedChecks: TreeCheckboxChange[] = [];
        const inheritChecked =
          !options?.manageCheckboxStateManually &&
          readTreeCheckboxState(parent?.item) === TreeItemCheckboxState.Checked;
        const result = entries.map(({ id, label, element, item, resourceUri }, index) => {
          const command = item?.command;
          nodes.set(id, { element, item, parentId, command, revision });
          if (!item?.collapsibleState) forgetChildren(id);
          if (inheritChecked) updateCheckbox(id, TreeItemCheckboxState.Checked, inheritedChecks);
          return {
            id,
            label,
            highlights: typeof item?.label === "object" ? item.label.highlights : undefined,
            icon: icons[index],
            tooltip: item?.tooltip,
            accessibilityInformation: item?.accessibilityInformation,
            resourceUri,
            description: description(item),
            contextValue: typeof item?.contextValue === "string" ? item.contextValue : undefined,
            collapsibleState: item?.collapsibleState ?? 0,
            checkboxState: item?.checkboxState,
            command: command
              ? { command: executeCommand, title: command.title, arguments: [id] }
              : undefined,
          };
        });
        setSelection(selectionIds.filter((id) => nodes.has(id)));
        emitCheckboxChanges(inheritedChecks);
        return result;
      } finally {
        if (requests.get(parentId) === request) requests.delete(parentId);
      }
    });

    const initialTitle = bridge.getTreeViewTitle?.(viewId);
    const canSelectMany = options?.canSelectMany === true;
    const registration =
      initialTitle === undefined
        ? bridge.callMain("tree.register", viewId, ...(canSelectMany ? [true] : []))
        : bridge.callMain("tree.register", viewId, canSelectMany, initialTitle);
    void registration.catch(console.error);
    function setPresentation(field: "title" | "description" | "message", value: string | undefined) {
      void registration
        .then(() => {
          if (!disposed) return bridge.callMain("tree.presentation", viewId, field, value ?? null);
        })
        .catch(console.error);
    }
    const changeSub = provider.onDidChangeTreeData?.(() => {
      revision++;
      requests.clear();
      void bridge.callMain("tree.refresh", viewId);
    });

    return {
      get selection() {
        return getSelection();
      },
      initialTitle,
      setPresentation,
      dispose() {
        if (disposed) return;
        disposed = true;
        changeSub?.dispose();
        bridge.commandHandlers.delete(cmd);
        bridge.commandHandlers.delete(focusCommand);
        void bridge.callMain("commands.unregister", focusCommand);
        bridge.commandHandlers.delete(executeCommand);
        bridge.commandHandlers.delete(visibilityCommand);
        bridge.commandHandlers.delete(checkboxCommand);
        bridge.commandHandlers.delete(selectionCommand);
        bridge.commandHandlers.delete(locateCommand);
        void bridge.callMain("commands.unregister", executeCommand);
        bridge.commandHandlers.delete(expansionCommand);
        nodes.clear();
        selectionIds = [];
        branches.clear();
        requests.clear();
        reveals.clear();
        void bridge.callMain("tree.unregister", viewId);
      },
      reveal,
    };
  };

  const createTreeView = <T>(
    viewId: string,
    options: {
      treeDataProvider: TreeDataProvider<T>;
      canSelectMany?: boolean;
      manageCheckboxStateManually?: boolean;
    },
  ) => {
    const checkboxEmitter = new EventEmitter<{
      readonly items: readonly [T, TreeItemCheckboxState][];
    }>();
    const selectionEmitter = new EventEmitter<{ readonly selection: readonly T[] }>();
    const expandEmitter = new EventEmitter<{ readonly element: T }>();
    const collapseEmitter = new EventEmitter<{ readonly element: T }>();
    const visibilityEmitter = new EventEmitter<{ readonly visible: boolean }>();
    let visible = false;
    const reg = registerTreeDataProvider(viewId, options.treeDataProvider, {
      onExpansionChange(element, expanded) {
        (expanded ? expandEmitter : collapseEmitter).fire(Object.freeze({ element }));
      },
      canSelectMany: options.canSelectMany,
      manageCheckboxStateManually: options.manageCheckboxStateManually,
      onCheckboxChange: (items) => checkboxEmitter.fire({ items }),
      onSelectionChange: (selection) => selectionEmitter.fire({ selection }),
      onVisibilityChange(next) {
        if (visible === next) return;
        visible = next;
        visibilityEmitter.fire({ visible });
      },
    });

    let title = reg.initialTitle;
    let description: string | undefined;
    let message: string | undefined = "";

    return {
      get title() {
        return title;
      },
      set title(value: string | undefined) {
        title = value ?? reg.initialTitle;
        reg.setPresentation("title", title);
      },
      get description() {
        return description;
      },
      set description(value) {
        description = value;
        reg.setPresentation("description", value);
      },
      get message() {
        return message;
      },
      set message(value) {
        message = value;
        reg.setPresentation("message", value);
      },
      get selection() {
        return reg.selection;
      },
      get visible() {
        return visible;
      },
      onDidChangeSelection: selectionEmitter.event,
      onDidChangeVisibility: visibilityEmitter.event,
      onDidExpandElement: expandEmitter.event,
      onDidCollapseElement: collapseEmitter.event,
      onDidChangeCheckboxState: checkboxEmitter.event,
      reveal: reg.reveal,
      dispose() {
        reg.dispose();
        visible = false;
        selectionEmitter.dispose();
        expandEmitter.dispose();
        collapseEmitter.dispose();
        visibilityEmitter.dispose();
        checkboxEmitter.dispose();
      },
    };
  };

  return { registerTreeDataProvider, createTreeView };
}
