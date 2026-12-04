<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: TreeView, Pane
  Adaptation: Lazy extension trees with compact child indentation, metadata, and labeled inline row actions.
-->
<script setup lang="ts">
import { ViewProgressSlot } from "@harness/ui-workbench";
import { useService } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import { ContextMenu } from "@harness/ui-menu";
import { IconButton, Notice } from "@harness/ui-components-base";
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
  description?: string;
  contextValue?: string;
  collapsibleState: number;
  resourceUri?: { path: string };
  command?: { command: string; arguments?: unknown[] };
}

const props = defineProps<{ viewIds?: readonly string[] }>();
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
}

const contents = reactive(new Map<string, TreeContent>());
const sections = new Map<string, HTMLElement>();
function setSection(viewId: string, element: unknown) {
  if (element instanceof HTMLElement) sections.set(viewId, element);
  else sections.delete(viewId);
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

async function openMenu(view: TreeViewState, node: TreeNode | undefined, event: MouseEvent | KeyboardEvent) {
  if (event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))) return;
  const row = event.currentTarget;
  if (!(row instanceof HTMLElement)) return;
  menuTarget.value = { view, context: { viewId: view.viewId, nodeId: node?.id } };
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  const anchor = row.querySelector<HTMLElement>(".ext-tree-row") ?? row;
  await nextTick();
  contextMenu.value?.show(event instanceof MouseEvent ? event : anchor, anchor);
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

const viewRows = computed(() =>
  viewList.value.map((view) => {
    const content = contents.get(view.viewId);
    return {
      view,
      rows: visibleRows(content),
      selected: new Set(view.selection),
      error: content?.errors.values().next().value,
    };
  }),
);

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

function selectRange(content: TreeContent, id: string, selection: readonly string[]): string[] {
  const ids = visibleRows(content).map(({ node }) => node.id);
  const target = ids.indexOf(id);
  const previousAnchor = content.selectionAnchor ?? selection.at(-1) ?? id;
  const anchor = ids.indexOf(previousAnchor);
  if (target < 0 || anchor < 0) return [id];
  content.selectionAnchor = previousAnchor;
  const previous = new Set([...selection, previousAnchor]);
  let first = anchor;
  let last = anchor;
  while (first > 0 && previous.has(ids[first - 1]!)) first--;
  while (last + 1 < ids.length && previous.has(ids[last + 1]!)) last++;
  const contiguous = new Set(ids.slice(first, last + 1));
  return [
    ...new Set([
      ...selection.filter((selected) => !contiguous.has(selected)),
      ...ids.slice(Math.min(anchor, target), Math.max(anchor, target) + 1),
    ]),
  ];
}

async function activateNode(viewId: string, node: TreeNode, event: MouseEvent) {
  const content = contents.get(viewId);
  if (!content) return;
  if (
    node.collapsibleState > 0 &&
    event.target instanceof Element &&
    event.target.closest(".ext-tree-twistie")
  ) {
    toggleNode(viewId, node);
    return;
  }
  const range = content.view.canSelectMany && event.shiftKey;
  const toggle =
    content.view.canSelectMany && (/Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey);
  const current = content.view.selection ?? [];
  const anchor = content.selectionAnchor;
  let next = [node.id];
  if (range) next = selectRange(content, node.id, current);
  else {
    content.selectionAnchor = node.id;
    if (toggle)
      next = current.includes(node.id)
        ? current.filter((id) => id !== node.id)
        : [...current, node.id];
  }
  const accepted = await setSelection(content, next, anchor);
  if (!accepted || range || toggle || extHost.treeViews.get(viewId) !== content.view) return;
  toggleNode(viewId, node);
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
  const row = sections.get(viewId)?.querySelector<HTMLButtonElement>(
    `[data-tree-node=${CSS.escape(id)}]`,
  );
  row?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (request.select) {
    const anchor = content.selectionAnchor;
    content.selectionAnchor = id;
    await setSelection(content, [id], anchor);
  }
  if (!current()) return;
  if (request.focus) row?.focus({ preventScroll: true });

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
    void commands.execute(node.command.command, ...(node.command.arguments ?? []));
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

function viewTitleActions(viewId: string) {
  const { commands: contributedCommands, viewTitle } = extHost.menuContributions;
  return resolveContributedMenuActions(
    viewTitle.filter((item) => item.group === "navigation"),
    contributedCommands,
    (when) => extHost.evaluateWhen(when, { view: viewId }),
    (command) => void extHost.executeCommand(command),
  );
}
</script>

<template>
  <div class="ext-tree-views">
    <div v-if="viewList.length === 0 && !props.viewIds" class="ext-tree-empty">No extension tree views</div>
    <section
      v-for="{ view, rows, selected, error } in viewRows"
      :key="view.viewId"
      :ref="(element) => setSection(view.viewId, element)"
      class="ext-tree-section"
      @contextmenu="openMenu(view, undefined, $event)"
      @keydown="openMenu(view, undefined, $event)"
      :data-tree-view="view.viewId"
      tabindex="-1"
    >
      <ViewProgressSlot :view-id="view.viewId" />
      <div class="ext-tree-header">
        <span class="ext-tree-title">{{ view.title ?? view.viewId }}</span>
        <span v-if="view.description" class="ext-tree-description">{{ view.description }}</span>
        <span class="ext-tree-actions" @click.stop>
          <IconButton
            v-for="action in viewTitleActions(view.viewId)"
            :key="action.id"
            :icon="action.icon"
            :label="action.title"
            @click="action.run()"
          />
        </span>
      </div>
      <div v-if="view.message" class="ext-tree-message">{{ view.message }}</div>
      <Notice v-if="error" severity="error" variant="banner" class="ext-tree-error">{{ error }}</Notice>
      <ExtensionWelcomeView v-if="rows.length === 0 && !error" :view-id="view.viewId" />
      <div
        role="tree"
        :aria-label="view.viewId"
        :aria-multiselectable="view.canSelectMany || undefined"
      >
        <div
          v-for="{ node, level, expanded } in rows"
          :key="node.id"
          class="ext-tree-node"
          @contextmenu="openMenu(view, node, $event)"
          @keydown="openMenu(view, node, $event)"
          role="treeitem"
          :aria-level="level + 1"
          :aria-expanded="node.collapsibleState > 0 ? expanded : undefined"
          :aria-selected="selected.has(node.id)"
          :class="{ selected: selected.has(node.id) }"
          :style="{ paddingInlineStart: `${level * 8}px` }"
        >
          <input
            v-if="checkboxState(node) !== undefined"
            type="checkbox"
            :checked="checkboxState(node) === 1"
            :aria-label="
              typeof node.checkboxState === 'object'
                ? (node.checkboxState.accessibilityInformation?.label ?? node.label)
                : node.label
            "
            @change="changeCheckbox(view.viewId, node, $event)"
          />
          <button
            type="button"
            class="ext-tree-row"
            :data-tree-node="node.id"
            :aria-expanded="node.collapsibleState > 0 ? expanded : undefined"
            @click="activateNode(view.viewId, node, $event)"
          >
            <span class="ext-tree-twistie" aria-hidden="true">{{
              node.collapsibleState > 0 ? (expanded ? "▾" : "▸") : "·"
            }}</span>
            <span class="ext-tree-label">{{ node.label }}</span>
            <span v-if="node.description" class="ext-tree-desc">{{ node.description }}</span>
          </button>
          <div v-if="inlineActions(view.viewId, node).length" class="ext-tree-inline-actions" role="group" :aria-label="`Actions for ${node.label}`" @click.stop>
            <IconButton
              v-for="action in inlineActions(view.viewId, node)"
              :key="action.id"
              :icon="action.icon"
              :label="action.title"
              @click="action.run()"
            />
          </div>
        </div>
      </div>
    </section>
    <ContextMenu ref="contextMenu" label="Tree item actions" :groups="menuGroups"
      :on-error="(error) => { if (menuTarget) contents.get(menuTarget.view.viewId)?.errors.set(undefined, String(error)); }" />
  </div>
</template>

<style scoped>
.ext-tree-views {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 6px 0;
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
  align-items: baseline;
  gap: 6px;
  font-weight: 600;
  padding: 4px 6px;
  text-transform: uppercase;
  font-size: 11px;
  opacity: 0.8;
}
.ext-tree-title,
.ext-tree-description {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ext-tree-description {
  color: var(--vscode-descriptionForeground, inherit);
  font-weight: normal;
  opacity: 0.85;
  text-transform: none;
}
.ext-tree-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
}
.ext-tree-message {
  padding: 4px 6px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ext-tree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  text-align: left;
  background: transparent;
  border: none;
  color: inherit;
  padding: 3px 6px;
  cursor: pointer;
}
.ext-tree-node {
  display: flex;
  align-items: center;
}
.ext-tree-label {
  flex-shrink: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ext-tree-desc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ext-tree-inline-actions {
  display: flex;
  flex-shrink: 0;
  visibility: hidden;
}
.ext-tree-node:hover .ext-tree-inline-actions,
.ext-tree-node.selected .ext-tree-inline-actions,
.ext-tree-node:focus-within .ext-tree-inline-actions {
  visibility: visible;
}
.ext-tree-node:hover {
  background: rgba(128, 128, 128, 0.14);
}
.ext-tree-node.selected {
  background: var(--vscode-list-inactiveSelectionBackground, rgba(128, 128, 128, 0.24));
  color: var(--vscode-list-inactiveSelectionForeground, inherit);
}
.ext-tree-section:focus-within .ext-tree-node.selected {
  background: var(--vscode-list-activeSelectionBackground, rgba(128, 128, 128, 0.32));
  color: var(--vscode-list-activeSelectionForeground, inherit);
}
.ext-tree-desc {
  opacity: 0.6;
  font-size: 11px;
}
.ext-tree-error {
  margin: 4px 6px;
}
</style>
