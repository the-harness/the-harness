<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: List, IconLabel, ActionBar. Adaptation: extension identity with image fallback, keyboard navigation and independent management actions. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { ref, watch } from "vue";
import type { ExtensionInfo } from "../types.ts";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiExtensionsService } from "./service.ts";
import { actionTooltip } from "./menus.ts";
import { ActionMenu, type MenuAction, type ResolvedMenuGroup } from "@harness/ui-menu";

const extensions = useService(UiExtensionsService);

const props = defineProps<{
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  readonly state?: ExtensionInfo["state"];
  readonly disabled?: boolean;
  readonly sourceLabel: string;
  readonly iconClass: string;
  readonly imageUrl?: string;
  readonly selected?: boolean;
  readonly primary?: readonly MenuAction[];
  readonly manage?: readonly ResolvedMenuGroup[];
}>();

const imageFailed = ref(false);
watch(() => props.imageUrl, () => { imageFailed.value = false; });

const emit = defineEmits<{
  select: [];
}>();

function navigate(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.currentTarget;
  if (!(target instanceof HTMLButtonElement)) return;
  const rows = [...(target.closest("ul")?.querySelectorAll<HTMLButtonElement>(".extension-row-target") ?? [])];
  const index = rows.indexOf(target);
  let next: HTMLButtonElement | undefined;
  switch (event.key) {
    case "ArrowDown": next = rows[Math.min(index + 1, rows.length - 1)]; break;
    case "ArrowUp": next = rows[Math.max(index - 1, 0)]; break;
    case "Home": next = rows[0]; break;
    case "End": next = rows.at(-1); break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  next?.focus();
}
</script>

<template>
  <li class="extension-row" :data-disabled="disabled || state === 'disabled' || undefined">
    <button
      type="button"
      class="extension-row-target"
      :aria-label="`Open details for ${name}`"
      :aria-current="selected || undefined"
      @click="emit('select')"
      @keydown="navigate"
    >
      <span class="extension-row-icon" aria-hidden="true">
        <img v-if="imageUrl && !imageFailed" :src="imageUrl" alt="" class="extension-row-img" @error="imageFailed = true" />
        <span v-else :class="iconClass" />
      </span>
      <span class="extension-row-copy">
        <span class="extension-row-header">
          <strong class="extension-row-name" :title="name">{{ name }}</strong>
          <span v-if="version" class="extension-row-version" :title="version">{{ version }}</span>
        </span>
        <span class="extension-row-description" :data-state="state" :title="description">{{ description ?? "" }}</span>
      </span>
    </button>
    <div class="extension-row-footer">
      <span class="extension-row-source" :title="sourceLabel">{{ sourceLabel }}</span>
      <div class="extension-row-actions">
        <slot name="actions">
          <Button
            v-for="item in primary"
            :key="item.id"
            variant="primary"
            :disabled="item.disabled"
            :title="actionTooltip(item)"
            @click="extensions.perform(async () => { await item.run(); })"
          >
            {{ item.label }}
          </Button>
          <ActionMenu
            v-if="manage?.length"
            :label="`Manage ${name}`"
            :groups="manage"
            :on-error="error => extensions.perform(async () => { throw error; })"
            align="end"
          >
            <span class="i-codicon-gear" aria-hidden="true" />
          </ActionMenu>
        </slot>
      </div>
    </div>
  </li>
</template>

<style scoped>
.extension-row {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  grid-template-rows: 33px 20px;
  gap: 1px 9px;
  padding: 6px 10px 5px 14px;
  --extension-icon-color: var(--accent);
}
.extension-row:hover,
.extension-row:focus-within {
  background: var(--hover);
}
.extension-row[data-disabled] .extension-row-target,
.extension-row[data-disabled] .extension-row-source {
  opacity: 0.6;
}
.extension-row:has(.extension-row-target[aria-current="true"]) {
  background: var(--selected);
  box-shadow: inset 2px 0 var(--selection-border);
}
.extension-row-target {
  grid-area: 1 / 1 / 3 / 3;
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  align-content: start;
  gap: 9px;
  min-width: 0;
  padding: 0;
  text-align: start;
  border-radius: 0;
}
.extension-row-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin-top: 5px;
  font-size: 26px;
  color: var(--extension-icon-color);
  background: transparent;
  overflow: hidden;
}
.extension-row-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.extension-row-copy {
  display: block;
  min-width: 0;
}
.extension-row-header {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}
.extension-row-name,
.extension-row-description,
.extension-row-source {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.extension-row-name {
  min-width: 0;
  color: var(--strong);
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
}
.extension-row-version {
  flex-shrink: 0;
  color: var(--muted);
  font-size: 11px;
  line-height: 18px;
}
.extension-row-description {
  color: var(--muted);
  font-size: 12px;
  line-height: 15px;
}
.extension-row-description[data-state="failed"] {
  color: var(--red);
}
.extension-row-footer {
  position: relative;
  grid-area: 2 / 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  min-width: 0;
  pointer-events: none;
}
.extension-row-source {
  color: var(--muted);
  font-size: 11px;
}
.extension-row-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  min-width: 0;
  max-width: 100%;
  gap: 3px;
  pointer-events: auto;
}
.extension-row-actions :deep(.menu-trigger) {
  width: 22px;
  height: 20px;
  min-height: 0;
  padding: 0;
  font-size: 14px;
}
.extension-row-actions :deep(.menu-trigger) { flex-shrink: 0; }
.extension-row-actions :deep(:is(.primary-button, .secondary-button)) {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 6px;
  line-height: 14px;
  font-size: 11px;
}
</style>
