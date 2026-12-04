<script setup lang="ts">
import type { PluginInfo } from "@harness/plugins/types";
import { Button } from "@harness/ui-components-base";
import { ActionMenu, type MenuAction, type ResolvedMenuGroup } from "@harness/ui-menu";

defineProps<{
  readonly name: string;
  readonly description?: string;
  readonly state?: PluginInfo["state"];
  readonly sourceLabel: string;
  readonly iconClass: string;
  readonly imageUrl?: string;
  readonly selected?: boolean;
  readonly primary?: readonly MenuAction[];
  readonly manage?: readonly ResolvedMenuGroup[];
}>();

const emit = defineEmits<{
  select: [];
}>();
</script>

<template>
  <li class="extension-row">
    <button
      type="button"
      class="extension-row-target"
      :aria-label="`Open details for ${name}`"
      :aria-current="selected || undefined"
      @click="emit('select')"
    >
      <span class="extension-row-icon" aria-hidden="true">
        <img v-if="imageUrl" :src="imageUrl" alt="" class="extension-row-img" />
        <span v-else :class="iconClass" />
      </span>
      <span class="extension-row-copy">
        <strong class="extension-row-name">{{ name }}</strong>
        <span class="extension-row-description" :data-state="state">{{ description ?? "" }}</span>
      </span>
    </button>
    <div class="extension-row-footer">
      <span class="extension-row-source">{{ sourceLabel }}</span>
      <div class="extension-row-actions">
        <slot name="actions">
          <Button
            v-for="item in primary"
            :key="item.id"
            variant="primary"
            :disabled="item.disabled"
            @click="item.run()"
          >
            {{ item.label }}
          </Button>
          <ActionMenu
            v-if="manage?.length"
            :label="`Manage ${name}`"
            :groups="manage"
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
  border-radius: 8px;
  font-size: 26px;
  color: var(--extension-icon-color);
  background: color-mix(in srgb, var(--extension-icon-color) 13%, transparent);
  overflow: hidden;
}
.extension-row-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.extension-row-copy {
  display: block;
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
  color: var(--strong);
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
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
.extension-row-actions :deep(:is(.primary-button, .secondary-button)) {
  padding: 1px 6px;
  line-height: 14px;
  font-size: 11px;
}
</style>
