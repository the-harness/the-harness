<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: Tree, IconLabel, CountBadge, ActionBar
  Adaptation: Source control provider header and commit input above a Tree of resource groups and files.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { FsPath } from "@harness/fs";
import { useOptionalService, useService } from "@harness/ui-di";
import { Tree, type ContextMenuAnchor, type TreeAction, type TreeNode } from "@harness/ui-components-tree";
import { scmGroupKey } from "./group-key.ts";
import ScmCommitInput from "./ScmCommitInput.vue";
import {
  UiScmService,
  type ScmInlineAction,
  type ScmMenuContext,
  type ScmProvider,
  type ScmResource,
} from "./index.ts";
import { scmProviderLabel } from "./provider-label.ts";
import {
  displayPathForUriLike,
  formatNativePathAsFileUri,
  formatScmPathUri,
  isFileLikeScheme,
  resolveRawPathOrUri,
  resolveUriLikePath,
  type ScmResourceUriLike,
} from "./resource-path.ts";
import { UiFileDecorationsService } from "@harness/ui-file-decorations";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ContextMenu } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";

const scm = useService(UiScmService);
const workspace = useService(UiWorkspaceService);
const fileDecorations = useOptionalService(UiFileDecorationsService);
const fileIcons = useService(UiFileIconsService);
const tabs = useService(UiTabsService);
const notifications = useService(UiNotificationService);
const { providers, collapsedGroups } = scm;
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuContext = shallowRef<ScmMenuContext>();
const menuGroups = computed(() => {
  const context = menuContext.value;
  return context && scm.isMenuTargetCurrent(context)
    ? scm.menu.resolve(context) : [];
});

async function openMenu(
  context: ScmMenuContext,
  event: MouseEvent | KeyboardEvent,
  customAnchor?: ContextMenuAnchor,
) {
  if (!customAnchor && (event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")))))) return;
  const anchor = customAnchor ?? (event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined);
  if (!anchor) return;
  menuContext.value = context;
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  const returnFocus = anchor instanceof HTMLElement && anchor.matches(".scm-provider")
    ? anchor.querySelector<HTMLElement>(".scm-header") ?? anchor
    : anchor instanceof HTMLElement
      ? anchor.closest<HTMLElement>(".vc-tree") ?? anchor
      : undefined;
  contextMenu.value?.show(
    event instanceof MouseEvent && event.type === "contextmenu" ? event : anchor,
    returnFocus,
  );
}

async function runInlineAction(action: ScmInlineAction) {
  try {
    await action.run();
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : String(error));
  }
}

const pathCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const selectedResource = ref<{ readonly key: string; readonly matchKey: string }>();

function resolveResource(resource: string | ScmResource) {
  const roots = workspace.roots.value;
  return typeof resource === "string"
    ? resolveRawPathOrUri(resource, roots)
    : resolveUriLikePath(resource.resourceUri, roots);
}

function resourceMatchKey(resource: string | ScmResource): string {
  const resolved = resolveResource(resource);
  if (resolved) return resolved.path.key;
  return typeof resource === "string" ? resource : resource.resourceUri.toString();
}

const activeTabPaths = computed(() => {
  const keys = new Set<string>();
  const roots = workspace.roots.value;
  const addUri = (raw?: string) => {
    if (!raw) return;
    const resolved = resolveRawPathOrUri(raw, roots);
    if (resolved) {
      keys.add(resolved.path.key);
    } else {
      keys.add(raw);
    }
  };
  const addUriLike = (uri?: ScmResourceUriLike | { readonly path?: string }) => {
    if (!uri) return;
    if ("scheme" in uri && typeof uri.scheme === "string" && typeof uri.path === "string") {
      const resolved = resolveUriLikePath(uri as ScmResourceUriLike, roots);
      if (resolved) {
        keys.add(resolved.path.key);
        return;
      }
      if (typeof uri.toString === "function") {
        keys.add(uri.toString());
        return;
      }
    }
    if (typeof uri.path === "string") {
      const resolved = resolveRawPathOrUri(uri.path, roots);
      keys.add(resolved ? resolved.path.key : uri.path);
    }
  };
  for (const group of tabs.groups.value) {
    const tab = group.activeTabId ? tabs.get(group.activeTabId) : undefined;
    if (!tab) continue;
    addUri(tab.resource?.uri);
    const descriptor = tab.descriptor as {
      readonly path?: FsPath;
      readonly originalPath?: FsPath;
      readonly modified?: ScmResourceUriLike | { readonly path?: string };
      readonly original?: ScmResourceUriLike | { readonly path?: string };
      readonly resource?: ScmResourceUriLike | { readonly path?: string };
    };
    if (descriptor.path instanceof FsPath) keys.add(descriptor.path.key);
    if (descriptor.originalPath instanceof FsPath) keys.add(descriptor.originalPath.key);
    addUriLike(descriptor.modified);
    addUriLike(descriptor.original);
    addUriLike(descriptor.resource);
  }
  return keys;
});

watch(
  () => tabs.groups.value.map((group) => group.activeTabId ?? "").join("|"),
  () => {
    if (selectedResource.value && !activeTabPaths.value.has(selectedResource.value.matchKey)) {
      selectedResource.value = undefined;
    }
  },
);

function resourceRowKey(provider: ScmProvider, groupId: string, resource: string | ScmResource): string {
  const id = typeof resource === "string" ? resource : resource.resourceUri.toString();
  return `${scmGroupKey(provider.handle, groupId)}:${id}`;
}

function openResourceRow(provider: ScmProvider, groupId: string, resource: string | ScmResource) {
  selectedResource.value = {
    key: resourceRowKey(provider, groupId, resource),
    matchKey: resourceMatchKey(resource),
  };
  void scm.openResource(resource);
}

function selectProvider(provider: ScmProvider) {
  for (const candidate of providers.value) candidate.selected = candidate === provider;
}

function resourcePath(resource: string | ScmResource): string {
  const resolved = resolveResource(resource);
  if (resolved) return resolved.path.display;
  return typeof resource === "string" ? resource : displayPathForUriLike(resource.resourceUri);
}

function compareResourcePaths(a: string | ScmResource, b: string | ScmResource): number {
  const pathA = resourcePath(a).replaceAll("\\", "/");
  const pathB = resourcePath(b).replaceAll("\\", "/");
  const segsA = pathA.split("/");
  const segsB = pathB.split("/");
  const limit = Math.min(segsA.length, segsB.length);
  for (let i = 0; i < limit; i++) {
    const cmp = pathCollator.compare(segsA[i]!, segsB[i]!);
    if (cmp !== 0) return cmp;
  }
  if (segsA.length !== segsB.length) return segsA.length - segsB.length;
  return pathA < pathB ? -1 : pathA > pathB ? 1 : 0;
}

function sortedResources(resources: readonly (string | ScmResource)[]): readonly (string | ScmResource)[] {
  return resources.length > 1 ? [...resources].sort(compareResourcePaths) : resources;
}

function resourceLabel(resource: string | ScmResource): string {
  const resolved = resolveResource(resource);
  if (resolved) return resolved.path.basename;
  const path = typeof resource === "string" ? resource : displayPathForUriLike(resource.resourceUri);
  return path.split(/[\\/]/).at(-1) || path;
}

function resourceDirectory(resource: string | ScmResource): string {
  const resolved = resolveResource(resource);
  const relative =
    resolved?.relativePath ??
    (typeof resource === "string" ? resource : displayPathForUriLike(resource.resourceUri)).replaceAll("\\", "/");
  return relative.slice(0, Math.max(0, relative.lastIndexOf("/")));
}

function resourceIcon(resource: string | ScmResource): string {
  const name = resourceLabel(resource);
  const contributed = fileIcons.getIconClass(name, { folder: false, expanded: false });
  if (contributed) return contributed;
  const ext = name.split(".").at(-1)?.toLowerCase() ?? "";
  if (ext === "vue") return "i-codicon-symbol-color";
  if (ext === "json") return "i-codicon-json";
  if (ext === "md") return "i-codicon-markdown";
  if (ext === "ts" || ext === "tsx" || ext === "js" || ext === "jsx") return "i-codicon-symbol-class";
  return "i-codicon-file";
}

function resourceUri(resource: string | ScmResource): string {
  if (typeof resource !== "string") return resource.resourceUri.toString();
  const resolved = resolveResource(resource);
  if (resolved) {
    const isRemote = Boolean(workspace.remote.value);
    return formatScmPathUri(resolved.path, isRemote);
  }
  return formatNativePathAsFileUri(resource);
}

function fallbackBadge(resource: string | ScmResource): string | undefined {
  if (typeof resource === "string") return "M";
  const tip = resource.decorations?.tooltip?.toLowerCase();
  if (!tip) return undefined;
  if (tip.includes("untracked")) return "U";
  if (tip.includes("added")) return "A";
  if (tip.includes("deleted")) return "D";
  if (tip.includes("renamed")) return "R";
  if (tip.includes("conflict")) return "C";
  if (tip.includes("modified")) return "M";
  return undefined;
}

function badgeColorForLetter(badge?: string): string {
  switch (badge?.toUpperCase()) {
    case "U":
    case "A":
      return "var(--vscode-gitDecoration-untrackedResourceForeground, var(--green, #73c991))";
    case "D":
      return "var(--vscode-gitDecoration-deletedResourceForeground, var(--red, #f14c4c))";
    case "C":
    case "!":
      return "var(--vscode-gitDecoration-conflictingResourceForeground, var(--red, #f14c4c))";
    case "R":
      return "var(--vscode-gitDecoration-renamedResourceForeground, var(--green, #73c991))";
    default:
      return "var(--vscode-gitDecoration-modifiedResourceForeground, var(--modified))";
  }
}

function resourceMeta(resource: string | ScmResource) {
  const decoration = fileDecorations?.get({ uri: resourceUri(resource) }, false, "explorer");
  const badge = decoration?.badge ?? fallbackBadge(resource);
  const color = decoration?.badgeColor ?? decoration?.color ?? (badge ? badgeColorForLetter(badge) : undefined);
  const tooltip = typeof resource === "string"
    ? (decoration?.tooltip ? `${resource} • ${decoration.tooltip}` : resource)
    : (resource.decorations?.tooltip ?? decoration?.tooltip ?? resource.command?.tooltip ?? resource.resourceUri.path);
  return { badge, color, nameColor: decoration?.color, tooltip };
}

interface ScmTreeTarget {
  readonly context: ScmMenuContext;
  readonly groupId: string;
  readonly resource?: string | ScmResource;
  readonly actions: readonly ScmInlineAction[];
}

function buildProviderTree(provider: ScmProvider) {
  const nodes: TreeNode[] = [];
  const targets = new Map<string, ScmTreeTarget>();
  const groupKeys: string[] = [];
  const selectedIds: string[] = [];

  for (const [gid, group] of provider.groups) {
    if (group.hideWhenEmpty && !group.resources.length) continue;
    const groupKey = scmGroupKey(provider.handle, gid);
    groupKeys.push(groupKey);
    const groupActions = scm.getInlineActions({ provider, group, groupId: gid });
    targets.set(groupKey, {
      context: { provider, group, groupId: gid },
      groupId: gid,
      actions: groupActions,
    });
    const children: TreeNode[] = sortedResources(group.resources).map((resource) => {
      const id = resourceRowKey(provider, gid, resource);
      const meta = resourceMeta(resource);
      const actions = scm.getInlineActions({ provider, group, groupId: gid, resource });
      targets.set(id, {
        context: { provider, group, groupId: gid, resource },
        groupId: gid,
        resource,
        actions,
      });
      if (selectedResource.value ? selectedResource.value.key === id : activeTabPaths.value.has(resourceMatchKey(resource))) {
        selectedIds.push(id);
      }
      return {
        id,
        label: resourceLabel(resource),
        description: resourceDirectory(resource) || undefined,
        icon: resourceIcon(resource),
        disabled:
          typeof resource !== "string" &&
          !resource.command &&
          !isFileLikeScheme(resource.resourceUri.scheme),
        actions: actions.map((action) => ({
          id: action.id,
          label: action.label,
          icon: action.icon || "i-codicon-play",
          disabled: action.disabled,
        })),
        decoration: {
          badge: meta.badge,
          badgeColor: meta.color,
          color: meta.nameColor,
          tooltip: meta.tooltip,
          strikethrough: typeof resource !== "string" && resource.decorations?.strikeThrough,
          faded: typeof resource !== "string" && resource.decorations?.faded,
        },
      };
    });
    nodes.push({
      id: groupKey,
      kind: "group",
      label: group.label,
      hasChildren: true,
      actions: groupActions.map((action) => ({
        id: action.id,
        label: action.label,
        icon: action.icon || "i-codicon-play",
        disabled: action.disabled,
      })),
      children,
    });
  }

  return {
    nodes,
    targets,
    groupKeys,
    expandedIds: groupKeys.filter((key) => !collapsedGroups.value.has(key)),
    selectedIds,
  };
}

const providerTrees = computed(() =>
  new Map(providers.value.map((provider) => [provider.handle, buildProviderTree(provider)])),
);

const headers = new Map<ScmProvider["handle"], HTMLElement>();
const trees = new Map<ScmProvider["handle"], InstanceType<typeof Tree>>();

function setProviderRef<T>(refs: Map<ScmProvider["handle"], T>, handle: ScmProvider["handle"], el: unknown) {
  if (el) refs.set(handle, el as T);
  else refs.delete(handle);
}

function focusHeader(index: number) {
  const provider = providers.value[index];
  if (provider) headers.get(provider.handle)?.focus();
}

function onHeaderKeydown(index: number, event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  event.stopPropagation();
  const up = event.key === "ArrowUp";
  const provider = providers.value[up ? index - 1 : index];
  const tree = provider && trees.get(provider.handle);
  if (tree) tree.focusEdge(up ? "last" : "first");
  else focusHeader(index + (up ? -1 : 1));
}

function updateExpanded(groupKeys: readonly string[], nextExpanded: readonly string[]) {
  const expandedSet = new Set(nextExpanded);
  const next = new Set(collapsedGroups.value);
  for (const key of groupKeys) {
    if (expandedSet.has(key)) next.delete(key);
    else next.add(key);
  }
  collapsedGroups.value = next;
}

function onTreeOpen(provider: ScmProvider, targets: ReadonlyMap<string, ScmTreeTarget>, node: TreeNode) {
  const target = targets.get(node.id);
  if (target?.resource !== undefined) {
    openResourceRow(provider, target.groupId, target.resource);
  }
}

function onTreeAction(targets: ReadonlyMap<string, ScmTreeTarget>, action: TreeAction, node: TreeNode) {
  const match = targets.get(node.id)?.actions.find((candidate) => candidate.id === action.id);
  if (match) void runInlineAction(match);
}

function onTreeContextMenu(
  provider: ScmProvider,
  targets: ReadonlyMap<string, ScmTreeTarget>,
  node: TreeNode | undefined,
  event: MouseEvent | KeyboardEvent,
  anchor?: ContextMenuAnchor,
) {
  const context = node ? targets.get(node.id)?.context : { provider };
  if (context) void openMenu(context, event, anchor);
}
</script>

<template>
  <section class="panel-fill changes-panel">
    <div v-if="providers.length === 0" class="changes-empty">
      No source control providers registered for this workspace.
    </div>
    <div v-for="(provider, index) in providers" :key="provider.handle" class="scm-provider"
      @focusin="selectProvider(provider)" @pointerdown="selectProvider(provider)"
      @contextmenu="openMenu({ provider }, $event)"
      @keydown="openMenu({ provider }, $event)">
      <div class="scm-header-row" @contextmenu="openMenu({ provider }, $event)">
        <button type="button" class="scm-header" :title="provider.rootPath || provider.label" aria-haspopup="menu"
          :ref="el => setProviderRef(headers, provider.handle, el)"
          @contextmenu="openMenu({ provider }, $event)"
          @keydown="onHeaderKeydown(index, $event)"
          @click="openMenu({ provider }, $event)">
          <span class="i-codicon-repo scm-provider-icon" aria-hidden="true" />
          <span class="scm-provider-name">{{ scmProviderLabel(provider) }}</span>
          <span v-if="scmProviderLabel(provider) !== provider.label" class="scm-provider-type">{{ provider.label }}</span>
        </button>
        <div class="scm-row-actions scm-header-actions">
          <button
            v-for="action in scm.getInlineActions({ provider })"
            :key="action.id"
            type="button"
            class="scm-inline-action"
            :title="action.label"
            :aria-label="action.label"
            :disabled="action.disabled"
            @click.stop="runInlineAction(action)"
          >
            <span :class="action.icon || 'i-codicon-play'" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="scm-inline-action"
            title="More Actions…"
            aria-label="More Actions"
            aria-haspopup="menu"
            @click.stop="openMenu({ provider }, $event)"
          >
            <span class="i-codicon-ellipsis" aria-hidden="true" />
          </button>
        </div>
      </div>
      <ScmCommitInput :provider="provider" @contextmenu.stop @keydown.stop />
      <Tree
        v-if="providerTrees.get(provider.handle)?.nodes.length"
        :ref="el => setProviderRef(trees, provider.handle, el)"
        height="auto"
        :multiple="false"
        expand-on-label
        :aria-label="`${scmProviderLabel(provider)} changes`"
        :nodes="providerTrees.get(provider.handle)!.nodes"
        :expanded-ids="providerTrees.get(provider.handle)!.expandedIds"
        :selected-ids="providerTrees.get(provider.handle)!.selectedIds"
        @focus-boundary="focusHeader($event === 'first' ? index : index + 1)"
        @update:expanded-ids="updateExpanded(providerTrees.get(provider.handle)!.groupKeys, $event)"
        @open="(node) => onTreeOpen(provider, providerTrees.get(provider.handle)!.targets, node)"
        @action="(action, node) => onTreeAction(providerTrees.get(provider.handle)!.targets, action, node)"
        @contextmenu="(node, event, anchor) => onTreeContextMenu(provider, providerTrees.get(provider.handle)!.targets, node, event, anchor)"
      >
        <template #trailing="{ node }">
          <span v-if="node.kind === 'group'" class="scm-group-count">{{ node.children?.length ?? 0 }}</span>
        </template>
      </Tree>
    </div>
    <ContextMenu ref="contextMenu" label="Source Control actions" :groups="menuGroups"
      :on-error="error => notifications.error(error instanceof Error ? error.message : String(error))" />
  </section>
</template>

<style scoped>
.changes-panel {
  display: flex;
  flex-direction: column;
  padding: 0;
  gap: 4px;
  min-width: 0;
  overflow: auto;
  background: var(--surface);
}

.changes-empty {
  font-size: 13px;
  color: var(--muted);
  padding: 10px 20px;
  overflow-wrap: anywhere;
}

.scm-provider {
  min-width: 0;
}

.scm-header-row {
  display: flex;
  align-items: center;
  height: 22px;
  padding-right: 8px;
}
.scm-header-row:hover { background: var(--hover); }

.scm-header {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  height: 22px;
  line-height: 22px;
  padding: 0 4px 0 8px;
  overflow: hidden;
  white-space: nowrap;
}
.scm-provider-icon {
  flex-shrink: 0;
  font-size: 14px;
  color: var(--muted);
}
.scm-provider-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.scm-provider-type { flex-shrink: 0; color: var(--muted); font-weight: normal; }
.scm-header:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.scm-group-count {
  flex-shrink: 0;
  box-sizing: border-box;
  min-width: 18px;
  height: 18px;
  padding: 3px 5px;
  border-radius: 11px;
  font-size: 11px;
  line-height: 12px;
  font-weight: normal;
  text-align: center;
  background: var(--vscode-badge-background, color-mix(in srgb, var(--surface), var(--fg) 17%));
  color: var(--vscode-badge-foreground, var(--fg));
}

.scm-row-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 1px;
}

.scm-inline-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  font-size: 14px;
  cursor: pointer;
}

.scm-inline-action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--fg) 12%, transparent);
  color: var(--fg);
}

.scm-inline-action:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.scm-inline-action:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
