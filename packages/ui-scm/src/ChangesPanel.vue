<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: List, IconLabel, CountBadge
  Adaptation: Compact source control groups with directory labels, theme tokens, stable resource focus and keyboard navigation.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUpdate, onUpdated, ref, shallowRef } from "vue";
import { useService } from "@harness/ui-di";
import { scmGroupKey } from "./group-key.ts";
import ScmCommitInput from "./ScmCommitInput.vue";
import { UiScmService, type ScmResource, type ScmMenuContext, type ScmProvider } from "@harness/ui-scm";
import { scmProviderLabel } from "./provider-label.ts";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { ContextMenu } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";

const scm = useService(UiScmService);
const workspace = useService(UiWorkspaceService);
const notifications = useService(UiNotificationService);
const { providers, collapsedGroups } = scm;
const panelElement = ref<HTMLElement>();
const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuContext = shallowRef<ScmMenuContext>();
const menuGroups = computed(() => {
  const context = menuContext.value;
  return context && scm.isMenuTargetCurrent(context)
    ? scm.menu.resolve(context) : [];
});
let focusedRow: { element: HTMLElement; index: number } | undefined;
const rowSelector = ".scm-header, .scm-group-title, .scm-resource-item";
onBeforeUpdate(() => {
  const focused = document.activeElement;
  const rows = [...(panelElement.value?.querySelectorAll<HTMLElement>(rowSelector) ?? [])];
  const index = rows.indexOf(focused as HTMLElement);
  focusedRow = index < 0 ? undefined : { element: focused as HTMLElement, index };
});
onUpdated(() => {
  if (!focusedRow || focusedRow.element.isConnected || document.activeElement !== document.body) return;
  const rows = [...(panelElement.value?.querySelectorAll<HTMLElement>(rowSelector) ?? [])];
  rows[Math.min(focusedRow.index, rows.length - 1)]?.focus();
});

async function openMenu(context: ScmMenuContext, event: MouseEvent | KeyboardEvent) {
  if (event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))) return;
  const anchor = event.currentTarget;
  if (!(anchor instanceof HTMLElement)) return;
  menuContext.value = context;
  if (!menuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  const returnFocus = anchor.matches(".scm-provider")
    ? anchor.querySelector<HTMLElement>(".scm-header") ?? anchor : anchor;
  contextMenu.value?.show(event instanceof MouseEvent && event.type === "contextmenu" ? event : anchor, returnFocus);
}

function resourceLabel(resource: string | ScmResource): string {
  const path = typeof resource === "string" ? resource : resource.resourceUri.path;
  return path.split("/").at(-1) || path;
}

function resourceDirectory(resource: string | ScmResource): string {
  const path = typeof resource === "string" ? resource : resource.resourceUri.path;
  const root = [...workspace.activeRoots.value]
    .sort((a, b) => b.length - a.length)
    .find((root) => path.startsWith(`${root.replace(/\/+$/, "")}/`));
  const relative = root ? path.slice(root.replace(/\/+$/, "").length + 1) : path;
  return relative.slice(0, Math.max(0, relative.lastIndexOf("/")));
}

function selectProvider(provider: ScmProvider) {
  for (const candidate of providers.value) candidate.selected = candidate === provider;
}

function navigate(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  const panel = event.currentTarget;
  if (!(target instanceof HTMLButtonElement) || !(panel instanceof HTMLElement) ||
    !target.matches(rowSelector)) return;
  const rows = [...panel.querySelectorAll<HTMLButtonElement>(rowSelector)];
  const index = rows.indexOf(target);
  let next: HTMLButtonElement | undefined;
  switch (event.key) {
    case "ArrowDown": next = rows[Math.min(index + 1, rows.length - 1)]; break;
    case "ArrowUp": next = rows[Math.max(index - 1, 0)]; break;
    case "Home": next = rows[0]; break;
    case "End": next = rows.at(-1); break;
    case "ArrowLeft":
      if (target.matches(".scm-resource-item")) next = target.closest(".scm-group")?.querySelector<HTMLButtonElement>(".scm-group-title") ?? undefined;
      else if (target.getAttribute("aria-expanded") === "true") target.click();
      break;
    case "ArrowRight":
      if (target.matches(".scm-group-title")) {
        if (target.getAttribute("aria-expanded") === "false") target.click();
        else next = target.closest(".scm-group")?.querySelector<HTMLButtonElement>(".scm-resource-item") ?? undefined;
      }
      break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  next?.focus();
}
</script>

<template>
  <section ref="panelElement" class="panel-fill changes-panel" @keydown="navigate">
    <div v-if="providers.length === 0" class="changes-empty">
      No source control providers registered for this workspace.
    </div>
    <div v-for="provider in providers" :key="provider.handle" class="scm-provider"
      @focusin="selectProvider(provider)" @pointerdown="selectProvider(provider)"
      @contextmenu="openMenu({ provider }, $event)"
      @keydown="openMenu({ provider }, $event)">
      <button type="button" class="scm-header" :title="provider.rootPath || provider.label" aria-haspopup="menu"
        @contextmenu="openMenu({ provider }, $event)"
        @keydown="openMenu({ provider }, $event)"
        @click="openMenu({ provider }, $event)">
        {{ scmProviderLabel(provider) }}
        <span v-if="scmProviderLabel(provider) !== provider.label" class="scm-provider-type">{{ provider.label }}</span>
      </button>
      <ScmCommitInput :provider="provider" @contextmenu.stop @keydown.stop />
      <template v-for="[gid, group] in provider.groups" :key="gid">
        <div v-if="!group.hideWhenEmpty || group.resources.length" class="scm-group">
          <button
            type="button"
            class="scm-group-title"
            @contextmenu="openMenu({ provider, group, groupId: gid }, $event)"
            @keydown="openMenu({ provider, group, groupId: gid }, $event)"
            :aria-expanded="!collapsedGroups.has(scmGroupKey(provider.handle, gid))"
            @click="scm.toggleGroup(provider, gid)"
          >
            <span
              :class="
                collapsedGroups.has(scmGroupKey(provider.handle, gid))
                  ? 'i-codicon-chevron-right'
                  : 'i-codicon-chevron-down'
              "
              aria-hidden="true"
            />
            <span class="scm-group-label" :title="group.label">{{ group.label }}</span>
            <span class="scm-group-count">{{ group.resources.length }}</span>
          </button>
          <ul v-if="!collapsedGroups.has(scmGroupKey(provider.handle, gid))" class="scm-resource-list">
            <li
              v-for="resource in group.resources"
              :key="typeof resource === 'string' ? resource : resource.resourceUri.toString()"
            >
              <button
                type="button"
                class="scm-resource-item"
                @contextmenu="openMenu({ provider, group, groupId: gid, resource }, $event)"
                @keydown="openMenu({ provider, group, groupId: gid, resource }, $event)"
                :class="{
                  'scm-resource-faded': typeof resource !== 'string' && resource.decorations?.faded,
                  'scm-resource-deleted':
                    typeof resource !== 'string' && resource.decorations?.strikeThrough,
                }"
                :aria-disabled="
                  typeof resource !== 'string' &&
                  !resource.command &&
                  resource.resourceUri.scheme !== 'file'
                "
                :title="
                  typeof resource === 'string'
                    ? resource
                    : (resource.decorations?.tooltip ??
                      resource.command?.tooltip ??
                      resource.resourceUri.path)
                "
                @click="scm.openResource(resource)"
              >
                <span class="scm-resource-label">
                  <span class="scm-resource-name">{{ resourceLabel(resource) }}</span>
                  <span class="scm-resource-directory">{{ resourceDirectory(resource) }}</span>
                </span>
                <span
                  v-if="typeof resource === 'string'"
                  class="scm-resource-badge"
                  aria-hidden="true"
                  >M</span
                >
              </button>
            </li>
          </ul>
        </div>
      </template>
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
  gap: 8px;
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

.scm-header {
  width: 100%;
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
  padding: 0 12px 0 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scm-header:hover { background: var(--hover); }
.scm-provider-type { margin-left: 6px; color: var(--muted); font-weight: normal; }
.scm-header:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.scm-group-title {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  background: transparent;
  border: none;
  color: inherit;
  cursor: pointer;
  font-size: 11px;
  font-weight: 600;
  box-sizing: border-box;
  height: 22px;
  padding: 0 12px 0 2px;
  line-height: 22px;
  text-align: left;
}

.scm-group-title > [aria-hidden] { flex-shrink: 0; }

.scm-group-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scm-group-title:hover { background: var(--hover); }
.scm-group-title:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.scm-group-count {
  margin-left: auto;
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

.scm-resource-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.scm-resource-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  box-sizing: border-box;
  height: 22px;
  line-height: 22px;
  font-size: 13px;
  gap: 6px;
  padding: 0 12px 0 20px;
  cursor: pointer;
  border-radius: 0;
}

.scm-resource-item:hover:not([aria-disabled="true"]) {
  background: var(--hover);
}

.scm-resource-item:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.scm-resource-item[aria-disabled="true"] {
  cursor: default;
}

.scm-resource-faded .scm-resource-name {
  opacity: 0.65;
}

.scm-resource-deleted .scm-resource-name {
  text-decoration: line-through;
}

.scm-resource-label {
  display: flex;
  align-items: baseline;
  min-width: 0;
  overflow: hidden;
  gap: 0.5em;
}

.scm-resource-directory {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.9em;
  color: var(--muted);
}

.scm-resource-name {
  flex-shrink: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scm-resource-badge {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--modified);
}
</style>
