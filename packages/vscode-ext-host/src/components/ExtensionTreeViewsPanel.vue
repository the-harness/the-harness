<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: TreeView, Pane, HighlightedLabel, IconLabel
  Adaptation: Lazy extension trees preserve item icons, highlighted labels and accessibility metadata alongside compact navigation and row actions.
-->
<script setup lang="ts">
import { ViewProgressSlot, ViewVisibility } from "@harness/ui-components-view";
import { useService } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import {
  computed,
  inject as injectVue,
  nextTick,
  onBeforeUnmount,
  onScopeDispose,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
import "monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon-modifiers.css";
import { activeContributions } from "@harness/vscode-contributions/contribution-state";
import { ContextMenu } from "@harness/ui-menu";
import { IconButton, Notice } from "@harness/ui-components-base";
import {
  Tree,
  type ContextMenuAnchor,
  type TreeAction,
  type TreeNode as ComponentTreeNode,
} from "@harness/ui-components-tree";
import { ExtensionHostClientService } from "../client.ts";
import { resolveContributedMenuActions } from "../menus.ts";
import ExtensionWelcomeView from "./ExtensionWelcomeView.vue";
import type { TreeRevealRequest } from "../tree-reveal.ts";
import {
  readTreeCheckboxState as checkboxState,
  writeTreeCheckboxState,
  type TreeCheckboxItem,
} from "../tree-checkbox.ts";
import type { TreeExpansionChange, TreeViewState } from "../main-thread/tree.ts";

interface TreeNode extends TreeCheckboxItem {
  id: string;
  label: string;
  highlights?: readonly [number, number][];
  icon?: { id: string; color?: string } | { light?: string; dark?: string };
  tooltip?: string | { value: string };
  accessibilityInformation?: { label: string; role?: string };
  description?: string;
  contextValue?: string;
  collapsibleState: number;
  resourceUri?: { path: string };
  command?: { command: string; arguments?: unknown[] };
}

const props = defineProps<{ viewIds?: readonly string[]; hideHeader?: boolean }>();
const extHost = useService(ExtensionHostClientService);
const commands = useService(UiCommandsService);

interface TreeContent {
  readonly view: TreeViewState;
  revision: number;
  readonly branches: Map<string | undefined, { revision: number; nodes: TreeNode[] }>;
  readonly expansion: Map<string, boolean>;
  readonly pending: Map<string | undefined, Promise<void>>;
  readonly errors: Map<string | undefined, string>;
  readonly reveal: NonNullable<TreeViewState["reveal"]>;
  selectionAnchor?: string;
  focusedNode?: string;
  actionError?: string;
}

const contents = reactive(new Map<string, TreeContent>());
const sections = new Map<string, HTMLElement>();
const treeRefs = new Map<string, InstanceType<typeof Tree>>();
function setSection(viewId: string, element: unknown) {
  if (element instanceof HTMLElement) sections.set(viewId, element);
  else sections.delete(viewId);
}
function setTreeRef(viewId: string, element: unknown) {
  if (element && typeof element === "object" && "reveal" in element) {
    treeRefs.set(viewId, element as InstanceType<typeof Tree>);
  } else {
    treeRefs.delete(viewId);
  }
}

const viewList = computed(() => {
  const all = Array.from(extHost.treeViews.values());
  if (!props.viewIds) return all;
  const allowed = new Set(props.viewIds);
  return all.filter((view) => allowed.has(view.viewId));
});
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuTarget = shallowRef<{ view: TreeViewState; context: { viewId: string; nodeId?: string } }>();
const menuGroups = computed(() => {
  const target = menuTarget.value;
  if (!target || extHost.treeViews.get(target.view.viewId) !== target.view) return [];
  const content = contents.get(target.context.viewId);
  if (!content) return [];
  const rows = visibleRows(content);
  const node = rows.find(({ node }) => node.id === target.context.nodeId)?.node;
  if (target.context.nodeId && !node) return [];
  const viewId = target.view.viewId;
  const { commands: contributedCommands, viewTitle, viewItemContext } = extHost.menuContributions;
  const contributedNodeActions = node
    ? resolveContributedMenuActions(
        viewItemContext.filter((item) => item.group !== "inline"),
        contributedCommands,
        (when) => extHost.evaluateWhen(when, { view: viewId, viewItem: node.contextValue }),
        (command) => void commands.execute(`__tree.execute.${viewId}`, node.id, command),
      )
    : [];
  const contributedViewActions = resolveContributedMenuActions(
    viewTitle.filter((item) => item.group !== "navigation"),
    contributedCommands,
    (when) => extHost.evaluateWhen(when, { view: viewId }),
    (command) => void extHost.executeCommand(command),
  );
  return extHost.treeMenu.resolve({
    viewId, node,
    expanded: !!node && isExpanded(content, node),
    canCollapse: rows.some(({ expanded }) => expanded),
    contributedNodeActions,
    contributedViewActions,
    open: async () => {
      if (!node?.command) return;
      const selection = content.view.selection?.includes(node.id) ? content.view.selection : [node.id];
      if (!await extHost.setTreeSelection(viewId, selection)) return;
      if (extHost.treeViews.get(viewId) !== content.view) return;
      content.view.selection = selection;
      await commands.execute(node.command.command, ...(node.command.arguments ?? []));
    },
    toggle: () => { if (node) toggleNode(viewId, node); },
    refresh: () => loadBranch(content),
    collapseAll: () => {
      for (const { node } of rows) if (node.collapsibleState) content.expansion.set(node.id, false);
    },
  });
});

async function openMenu(
  view: TreeViewState,
  node: TreeNode | undefined,
  event: MouseEvent | KeyboardEvent,
  customAnchor?: ContextMenuAnchor,
) {
  if (!customAnchor && (event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")))))) return;
  const anchor = customAnchor ?? (event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined);
  if (!anchor) return;
  menuTarget.value = { view, context: { viewId: view.viewId, nodeId: node?.id } };
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  const returnFocus =
    anchor instanceof HTMLElement ? anchor.closest<HTMLElement>(".vc-tree") ?? anchor : undefined;
  await nextTick();
  contextMenu.value?.show(
    event instanceof MouseEvent && event.type === "contextmenu" ? event : anchor,
    returnFocus,
  );
}

function unbindReveal(content: TreeContent): void {
  if (content.view.reveal === content.reveal) content.view.reveal = undefined;
}
onBeforeUnmount(() => {
  for (const content of contents.values()) unbindReveal(content);
  contents.clear();
});

watch(
  () =>
    viewList.value.reduce<{ viewId: string; focusRevision: number } | undefined>(
      (latest, view) =>
        view.focusRevision > (latest?.focusRevision ?? 0)
          ? { viewId: view.viewId, focusRevision: view.focusRevision }
          : latest,
      undefined,
    ),
  async (view) => {
    if (!view?.focusRevision) return;
    await nextTick();
    sections.get(view.viewId)?.focus();
  },
  { immediate: true },
);

function isExpanded(content: TreeContent, node: TreeNode): boolean {
  return (
    node.collapsibleState > 0 && (content.expansion.get(node.id) ?? node.collapsibleState === 2)
  );
}

function clearBranch(content: TreeContent, parentId: string): void {
  const children = content.branches.get(parentId)?.nodes ?? [];
  content.branches.delete(parentId);
  content.pending.delete(parentId);
  content.errors.delete(parentId);
  for (const child of children) {
    forgetNode(content, child.id);
  }
}

function forgetNode(content: TreeContent, id: string): void {
  content.expansion.delete(id);
  if (content.selectionAnchor === id) content.selectionAnchor = undefined;
  if (content.view.selection?.includes(id))
    content.view.selection = content.view.selection.filter((selected) => selected !== id);
  clearBranch(content, id);
}

function loadBranch(content: TreeContent, parentId?: string, reuse = false): Promise<void> {
  const pending = content.pending.get(parentId);
  if (pending) return pending;
  const { viewId, revision } = content.view;
  if (reuse && content.branches.get(parentId)?.revision === revision) return Promise.resolve();
  const current = () =>
    contents.get(viewId) === content &&
    extHost.treeViews.get(viewId) === content.view &&
    content.view.revision === revision &&
    content.pending.get(parentId) === request;
  const request: Promise<void> = Promise.resolve().then(async () => {
    try {
      if (!current()) return;
      const nodes = (await extHost.getTreeChildren(viewId, parentId)) as TreeNode[] | null;
      if (!nodes || !current()) return;
      const next = new Set(nodes.map((node) => node.id));
      for (const previous of content.branches.get(parentId)?.nodes ?? []) {
        if (next.has(previous.id)) continue;
        forgetNode(content, previous.id);
      }
      content.branches.set(parentId, { revision, nodes });
      content.errors.delete(parentId);
      for (const node of nodes) {
        if (node.collapsibleState === 0) clearBranch(content, node.id);
        else if (isExpanded(content, node)) void loadBranch(content, node.id, reuse);
      }
    } catch (error) {
      if (current())
        content.errors.set(parentId, error instanceof Error ? error.message : String(error));
    } finally {
      if (current()) content.pending.delete(parentId);
    }
  });
  content.pending.set(parentId, request);
  return request;
}

watch(
  () => viewList.value.map((view) => ({ view, revision: view.revision })),
  (views) => {
    for (const [id, content] of contents) {
      if (extHost.treeViews.has(id)) continue;
      unbindReveal(content);
      contents.delete(id);
    }
    for (const { view, revision } of views) {
      let content = contents.get(view.viewId);
      if (content?.view !== view) {
        if (content) unbindReveal(content);
        const next: TreeContent = reactive({
          view,
          revision,
          branches: new Map(),
          expansion: new Map(),
          pending: new Map(),
          errors: new Map(),
          reveal: (request: TreeRevealRequest, locate: Parameters<TreeContent["reveal"]>[1]) =>
            revealNode(next, request, locate),
        });
        content = next;
        contents.set(view.viewId, content);
        view.reveal = content.reveal;
      } else if (content.revision === revision) {
        continue;
      }
      content.revision = revision;
      content.pending.clear();
      void loadBranch(content);
    }
  },
  { immediate: true },
);

function visibleRows(content: TreeContent | undefined, includeCollapsed = false) {
  const rows: { node: TreeNode; level: number; expanded: boolean }[] = [];
  if (!content) return rows;
  const visited = new Set<string>();
  function visit(tree: TreeContent, level: number, parentId?: string) {
    for (const node of tree.branches.get(parentId)?.nodes ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const expanded = isExpanded(tree, node);
      rows.push({ node, level, expanded });
      if (expanded || includeCollapsed) visit(tree, level + 1, node.id);
    }
  }
  visit(content, 0);
  return rows;
}

const panelVisibility = injectVue(ViewVisibility, undefined);
const visibleViews = new Set<TreeViewState>();
watch(
  () => new Set(panelVisibility?.value ? viewList.value : []),
  (next) => {
    for (const view of visibleViews) {
      if (next.has(view)) continue;
      visibleViews.delete(view);
      view.setVisible(false);
    }
    for (const view of next) {
      if (visibleViews.has(view)) continue;
      visibleViews.add(view);
      view.setVisible(true);
    }
  },
  { immediate: true, flush: "sync" },
);
onScopeDispose(() => {
  for (const view of visibleViews) view.setVisible(false);
});

type ContributedInlineAction = ReturnType<typeof inlineActions>[number];

function buildTreeModel(viewId: string, content: TreeContent | undefined) {
  const nodeMap = new Map<string, TreeNode>();
  const actionMap = new Map<string, ContributedInlineAction[]>();
  const expandedIds: string[] = [];
  if (!content) return { nodes: [] as ComponentTreeNode[], nodeMap, actionMap, expandedIds };

  const visited = new Set<string>();
  function visit(parentId?: string): ComponentTreeNode[] {
    const result: ComponentTreeNode[] = [];
    for (const node of content!.branches.get(parentId)?.nodes ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      nodeMap.set(node.id, node);
      const actions = inlineActions(viewId, node);
      actionMap.set(node.id, actions);
      const expanded = isExpanded(content!, node);
      if (expanded) expandedIds.push(node.id);
      const check = checkboxState(node);
      const children =
        node.collapsibleState > 0 && content!.branches.has(node.id) ? visit(node.id) : undefined;
      result.push({
        id: node.id,
        label: node.label,
        description: node.description,
        icon: "",
        ariaLabel: node.accessibilityInformation?.label,
        role: node.accessibilityInformation?.role,
        hasChildren: node.collapsibleState > 0,
        loading: content!.pending.has(node.id),
        checkbox:
          check !== undefined
            ? {
                checked: check === 1,
                tooltip: typeof node.checkboxState === "object" ? node.checkboxState.tooltip : undefined,
                ariaLabel:
                  typeof node.checkboxState === "object"
                    ? (node.checkboxState.accessibilityInformation?.label ?? node.label)
                    : node.label,
              }
            : undefined,
        actions: actions.map((action) => ({
          id: action.id,
          label: action.title,
          icon: action.icon,
          disabled: action.enabled === false,
        })),
        decoration: {
          tooltip:
            typeof node.tooltip === "string"
              ? node.tooltip
              : (node.tooltip?.value ?? node.label),
        },
        children,
      });
    }
    return result;
  }

  return { nodes: visit(), nodeMap, actionMap, expandedIds };
}

const viewRows = computed(() =>
  viewList.value.map((view) => {
    const content = contents.get(view.viewId);
    const model = buildTreeModel(view.viewId, content);
    return {
      view,
      ...model,
      loading: !!content?.pending.has(undefined) && !content.branches.has(undefined),
      error: content?.errors.values().next().value ?? content?.actionError,
    };
  }),
);

function iconClass(node: TreeNode, expanded: boolean) {
  if (!node.icon || !("id" in node.icon)) return undefined;
  const { id } = node.icon;
  if (node.resourceUri && (id === "file" || id === "folder")) {
    const fileIcon = activeContributions.value?.getFileIconClass(node.resourceUri.path, {
      folder: id === "folder", expanded,
    });
    if (fileIcon) return fileIcon;
  }
  const [name, modifier] = id.split("~");
  return [`i-codicon-${name}`, modifier ? `codicon-modifier-${modifier}` : undefined];
}

function labelParts(node: TreeNode) {
  const parts: { text: string; highlight?: boolean }[] = [];
  let offset = 0;
  for (const [start, end] of [...(node.highlights ?? [])].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(offset, Math.min(node.label.length, start));
    const to = Math.min(node.label.length, end);
    if (to <= from) continue;
    if (from > offset) parts.push({ text: node.label.slice(offset, from) });
    parts.push({ text: node.label.slice(from, to), highlight: true });
    offset = to;
  }
  if (offset < node.label.length) parts.push({ text: node.label.slice(offset) });
  return parts;
}

watch(
  () =>
    Array.from(contents.values(), (content) => ({ content, overrides: new Map(content.expansion) })),
  (next, previous) => {
    const previousOverrides = new Map(
      previous.map(({ content, overrides }) => [content, overrides]),
    );
    for (const { content, overrides } of next) {
      const before = previousOverrides.get(content);
      if (!before || extHost.treeViews.get(content.view.viewId) !== content.view) continue;
      const modified = new Map(
        [...overrides].filter(([id, expanded]) => before.get(id) !== expanded),
      );
      if (!modified.size) continue;

      const changes: TreeExpansionChange[] = [];
      for (const { node } of visibleRows(content, true)) {
        const expanded = modified.get(node.id);
        const wasExpanded = before.get(node.id) ?? node.collapsibleState === 2;
        if (node.collapsibleState > 0 && expanded !== undefined && expanded !== wasExpanded) {
          changes.push({ id: node.id, expanded });
        }
      }
      if (changes.length)
        void extHost.notifyTreeExpansion(content.view.viewId, changes).catch(console.error);
    }
  },
);

async function runTreeAction(viewId: string, action: () => unknown | Promise<unknown>) {
  const content = contents.get(viewId);
  if (!content) return;
  try {
    await action();
    if (contents.get(viewId) === content) content.actionError = undefined;
  } catch (error) {
    if (contents.get(viewId) === content)
      content.actionError = error instanceof Error ? error.message : String(error);
  }
}

function onTreeExpandedChange(viewId: string, prevExpanded: readonly string[], nextExpanded: readonly string[]) {
  const content = contents.get(viewId);
  if (!content) return;
  const prev = new Set(prevExpanded);
  const next = new Set(nextExpanded);
  for (const id of next) {
    if (!prev.has(id)) {
      content.expansion.set(id, true);
      void loadBranch(content, id);
    }
  }
  for (const id of prev) {
    if (!next.has(id)) {
      content.expansion.set(id, false);
    }
  }
}

function onTreeSelectionChange(viewId: string, ids: readonly string[]) {
  const content = contents.get(viewId);
  if (!content) return;
  const anchor = content.selectionAnchor;
  if (ids.length === 1) content.selectionAnchor = ids[0];
  void runTreeAction(viewId, () => setSelection(content, [...ids], anchor));
}

function onTreeOpen(viewId: string, nodeMap: ReadonlyMap<string, TreeNode>, node: ComponentTreeNode) {
  const extNode = nodeMap.get(node.id);
  if (extNode && extNode.collapsibleState === 0 && extNode.command?.command) {
    void runTreeAction(viewId, () =>
      commands.execute(extNode.command!.command, ...(extNode.command!.arguments ?? [])),
    );
  }
}

function onTreeCheck(
  viewId: string,
  nodeMap: ReadonlyMap<string, TreeNode>,
  node: ComponentTreeNode,
  event: Event,
) {
  const extNode = nodeMap.get(node.id);
  if (extNode) void runTreeAction(viewId, () => changeCheckbox(viewId, extNode, event));
}

function onTreeAction(
  viewId: string,
  actionMap: ReadonlyMap<string, ContributedInlineAction[]>,
  action: TreeAction,
  node: ComponentTreeNode,
) {
  const match = actionMap.get(node.id)?.find((candidate) => candidate.id === action.id);
  if (match) void runTreeAction(viewId, () => match.run());
}

function onTreeContextMenu(
  view: TreeViewState,
  nodeMap: ReadonlyMap<string, TreeNode>,
  node: ComponentTreeNode | undefined,
  event: MouseEvent | KeyboardEvent,
  anchor?: ContextMenuAnchor,
) {
  const extNode = node ? nodeMap.get(node.id) : undefined;
  void openMenu(view, extNode, event, anchor);
}

async function setSelection(
  content: TreeContent,
  ids: string[],
  previousAnchor?: string,
): Promise<boolean> {
  const current = content.view.selection;
  content.view.selection = ids;
  const requested = content.view.selection;
  let accepted = false;
  try {
    accepted = await extHost.setTreeSelection(content.view.viewId, ids);
    return accepted;
  } finally {
    if (!accepted && content.view.selection === requested) {
      content.view.selection = current;
      content.selectionAnchor = previousAnchor;
    }
  }
}

async function revealNode(
  content: TreeContent,
  request: TreeRevealRequest,
  locate: Parameters<TreeContent["reveal"]>[1],
): Promise<void> {
  const { viewId } = content.view;
  const current = () =>
    contents.get(viewId) === content &&
    extHost.treeViews.get(viewId) === content.view &&
    content.view.revision === request.revision;
  let target: TreeNode | undefined;
  for (let index = 0; index < request.length; index++) {
    const parentId = target?.id;
    await loadBranch(content, parentId, true);
    if (!current()) return;
    const error = content.errors.get(parentId);
    if (error !== undefined) throw new Error(error);
    const id = await locate(index, parentId);
    if (!current()) return;
    target = content.branches.get(parentId)?.nodes.find((node) => node.id === id);
    if (!target) throw new Error(`Cannot resolve tree item in ${viewId}`);
    if (index < request.length - 1) {
      if (!target.collapsibleState) throw new Error(`Cannot expand tree item in ${viewId}`);
      content.expansion.set(target.id, true);
    }
  }
  if (!target) {
    if (request.focus) sections.get(viewId)?.focus();
    return;
  }

  const id = target.id;
  await nextTick();
  if (!current()) return;
  treeRefs.get(viewId)?.reveal(id);
  const row = sections.get(viewId)?.querySelector<HTMLElement>(
    `[data-id=${CSS.escape(id)}]`,
  );
  row?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (request.select) {
    const anchor = content.selectionAnchor;
    content.selectionAnchor = id;
    await setSelection(content, [id], anchor);
  }
  if (!current()) return;
  if (request.focus) treeRefs.get(viewId)?.focus(id);

  let level = [target];
  for (let depth = 0; level.length && depth < request.expand; depth++) {
    const parents = level.filter((node) => node.collapsibleState > 0);
    for (const parent of parents) content.expansion.set(parent.id, true);
    await Promise.all(parents.map((parent) => loadBranch(content, parent.id, true)));
    if (!current()) return;
    level = parents.flatMap((parent) => {
      const branch = content.branches.get(parent.id);
      return branch?.revision === request.revision ? branch.nodes : [];
    });
  }
}

function toggleNode(viewId: string, node: TreeNode) {
  if (node.collapsibleState > 0) {
    const content = contents.get(viewId);
    if (!content) return;
    const expanding = !isExpanded(content, node);
    content.expansion.set(node.id, expanding);
    if (expanding) void loadBranch(content, node.id);
    return;
  }
  if (node.command?.command) {
    return commands.execute(node.command.command, ...(node.command.arguments ?? []));
  }
}

async function changeCheckbox(viewId: string, node: TreeNode, event: Event) {
  const content = contents.get(viewId);
  if (!content) return;
  const revision = content.view.revision;
  const input = event.target as HTMLInputElement;
  const current = () =>
    contents.get(viewId) === content &&
    extHost.treeViews.get(viewId) === content.view &&
    content.view.revision === revision;
  try {
    const changes = await extHost.setTreeCheckboxState(viewId, node.id, input.checked ? 1 : 0);
    if (!current()) return;
    const states = new Map(changes.map(({ id, state }) => [id, state]));
    for (const { node: item } of visibleRows(content, true)) {
      const state = states.get(item.id);
      if (state !== undefined) writeTreeCheckboxState(item, state);
    }
  } finally {
    if (current()) {
      const row = visibleRows(content).find(({ node: item }) => item.id === node.id);
      if (row) input.checked = checkboxState(row.node) === 1;
    }
  }
}
function inlineActions(viewId: string, node: TreeNode) {
  const { commands: contributedCommands, viewItemContext } = extHost.menuContributions;
  return resolveContributedMenuActions(
    viewItemContext.filter((item) => item.group === "inline"),
    contributedCommands,
    (when) => extHost.evaluateWhen(when, { view: viewId, viewItem: node.contextValue }),
    (command) => {
      void commands.execute(`__tree.execute.${viewId}`, node.id, command).catch((error) => {
        contents.get(viewId)?.errors.set(undefined, String(error));
      });
    },
  );
}

const collapsedSections = reactive(new Set<string>());

function toggleSection(viewId: string) {
  if (collapsedSections.has(viewId)) collapsedSections.delete(viewId);
  else collapsedSections.add(viewId);
}

function viewTitleActions(viewId: string) {
  const { commands: contributedCommands, viewTitle } = extHost.menuContributions;
  return resolveContributedMenuActions(
    viewTitle.filter((item) => item.group === "navigation"),
    contributedCommands,
    (when) => extHost.evaluateWhen(when, { view: viewId }),
    (command) => void runTreeAction(viewId, () => extHost.executeCommand(command)),
  );
}
</script>

<template>
  <div class="ext-tree-views">
    <div v-if="viewList.length === 0 && !props.viewIds" class="ext-tree-empty">No extension tree views</div>
    <section
      v-for="{ view, nodes, nodeMap, actionMap, expandedIds, loading, error } in viewRows"
      :key="view.viewId"
      :ref="(element) => setSection(view.viewId, element)"
      class="ext-tree-section"
      @contextmenu="openMenu(view, undefined, $event)"
      @keydown="openMenu(view, undefined, $event)"
      :data-tree-view="view.viewId"
      tabindex="-1"
    >
      <ViewProgressSlot :view-id="view.viewId" />
      <div v-if="!props.hideHeader" class="ext-tree-header">
        <button
          type="button"
          class="ext-tree-toggle"
          :aria-expanded="!collapsedSections.has(view.viewId)"
          @click="toggleSection(view.viewId)"
        >
          <span
            class="ext-tree-chevron"
            :class="collapsedSections.has(view.viewId) ? 'i-codicon-chevron-right' : 'i-codicon-chevron-down'"
            aria-hidden="true"
          />
          <span class="ext-tree-title" :title="view.title ?? view.viewId">{{ view.title ?? view.viewId }}</span>
          <span v-if="view.description" class="ext-tree-description">{{ view.description }}</span>
        </button>
        <span class="ext-tree-actions" @click.stop>
          <IconButton
            v-for="action in viewTitleActions(view.viewId)"
            :key="action.id"
            :icon="action.icon"
            :label="action.title"
            :disabled="action.enabled === false"
            @click="action.run()"
          />
        </span>
      </div>
      <template v-if="props.hideHeader || !collapsedSections.has(view.viewId)">
      <div v-if="view.message" class="ext-tree-message">{{ view.message }}</div>
      <Notice v-if="error" severity="error" variant="banner" class="ext-tree-error">{{ error }}</Notice>
      <div v-if="loading" role="status" class="ext-tree-message">Loading resources…</div>
      <ExtensionWelcomeView v-if="nodes.length === 0 && !error && !loading" :view-id="view.viewId" />
      <Tree
        v-if="nodes.length"
        :ref="(el) => setTreeRef(view.viewId, el)"
        height="auto"
        expand-on-label
        :aria-label="view.viewId"
        :multiple="Boolean(view.canSelectMany)"
        :nodes="nodes"
        :expanded-ids="expandedIds"
        :selected-ids="view.selection ?? []"
        @update:expanded-ids="onTreeExpandedChange(view.viewId, expandedIds, $event)"
        @update:selected-ids="onTreeSelectionChange(view.viewId, $event)"
        @open="(node) => onTreeOpen(view.viewId, nodeMap, node)"
        @check="(node, _checked, event) => onTreeCheck(view.viewId, nodeMap, node, event)"
        @action="(action, node) => onTreeAction(view.viewId, actionMap, action, node)"
        @contextmenu="(node, event, anchor) => onTreeContextMenu(view, nodeMap, node, event, anchor)"
      >
        <template #icon="{ node, expanded }">
          <template v-if="nodeMap.get(node.id)?.icon">
            <span
              v-if="'id' in nodeMap.get(node.id)!.icon!"
              class="ext-tree-icon"
              :class="iconClass(nodeMap.get(node.id)!, expanded)"
              :style="(nodeMap.get(node.id)!.icon as { id: string; color?: string }).color ? { color: `var(--vscode-${(nodeMap.get(node.id)!.icon as { id: string; color?: string }).color!.replaceAll('.', '-')})` } : undefined"
              aria-hidden="true"
            />
            <template v-else>
              <img
                v-if="(nodeMap.get(node.id)!.icon as { light?: string }).light"
                class="ext-tree-icon ext-tree-icon-light"
                :src="(nodeMap.get(node.id)!.icon as { light?: string }).light"
                alt=""
              />
              <img
                v-if="(nodeMap.get(node.id)!.icon as { dark?: string }).dark"
                class="ext-tree-icon ext-tree-icon-dark"
                :src="(nodeMap.get(node.id)!.icon as { dark?: string }).dark"
                alt=""
              />
            </template>
          </template>
        </template>
        <template #label="{ node }">
          <span class="vc-tree-label ext-tree-label">
            <span
              v-for="(part, index) in labelParts(nodeMap.get(node.id)!)"
              :key="index"
              :class="{ 'ext-tree-highlight': part.highlight }"
            >{{ part.text }}</span>
          </span>
        </template>
      </Tree>
      </template>
    </section>
    <ContextMenu ref="contextMenu" label="Tree item actions" :groups="menuGroups"
      :on-error="(error) => { if (menuTarget) contents.get(menuTarget.view.viewId)?.errors.set(undefined, String(error)); }" />
  </div>
</template>

<style scoped>
.ext-tree-views {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  font-size: 12px;
}
.ext-tree-empty {
  opacity: 0.6;
  padding: 8px;
}
.ext-tree-section {
  position: relative;
}
.ext-tree-section > :deep(.extension-view-progress) {
  inset: 0 0 auto;
}
.ext-tree-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: 22px;
  font-weight: 600;
  padding: 0 8px 0 4px;
  text-transform: uppercase;
  font-size: 11px;
  color: var(--vscode-sideBarSectionHeader-foreground, var(--fg));
  background: var(--vscode-sideBarSectionHeader-background, transparent);
  border-top: 1px solid var(--vscode-sideBarSectionHeader-border, var(--border));
}
.ext-tree-header:hover {
  background: var(--hover);
}
.ext-tree-toggle {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 22px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-transform: inherit;
  text-align: left;
  cursor: pointer;
}
.ext-tree-toggle:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
.ext-tree-chevron {
  flex-shrink: 0;
  font-size: 14px;
}
.ext-tree-title,
.ext-tree-description {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ext-tree-description {
  color: var(--vscode-descriptionForeground, var(--muted));
  font-weight: normal;
  text-transform: none;
}
.ext-tree-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.ext-tree-actions :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 0;
  font-size: 16px;
  border-radius: 3px;
}
.ext-tree-message {
  padding: 4px 6px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ext-tree-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-right: 6px;
  flex-shrink: 0;
}
.ext-tree-icon-light {
  display: none;
}
:global(:root[data-theme="light"] .ext-tree-icon-light) {
  display: inline-flex;
}
:global(:root[data-theme="light"] .ext-tree-icon-dark) {
  display: none;
}
.ext-tree-highlight {
  color: var(--vscode-list-highlightForeground, #2aaaff);
  font-weight: 600;
}
.ext-tree-section :deep(.vc-tree-description) {
  flex: 0 0 auto;
  max-width: 50%;
}
.ext-tree-section :deep(.vc-tree-row.selected) {
  background: var(--vscode-list-inactiveSelectionBackground, rgba(128, 128, 128, 0.24));
  color: var(--vscode-list-inactiveSelectionForeground, inherit);
}
.ext-tree-section:focus-within :deep(.vc-tree-row.selected) {
  background: var(--vscode-list-activeSelectionBackground, rgba(128, 128, 128, 0.32));
  color: var(--vscode-list-activeSelectionForeground, inherit);
}
.ext-tree-error {
  margin: 4px 6px;
}
</style>
