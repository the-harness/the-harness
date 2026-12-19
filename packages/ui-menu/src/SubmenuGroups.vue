<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Menu. Adaptation: reactive submenu availability with Reka navigation and pointer grace. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, ref, watch, watchEffect } from "vue";
import {
  DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent, DropdownMenuPortal,
  ContextMenuSub, ContextMenuSubTrigger, ContextMenuSubContent, ContextMenuPortal,
} from "reka-ui";
import MenuGroups from "./MenuGroups.vue";
import type { MenuItem, ResolvedMenuGroup } from "./menu.ts";
import { guardMenuComposition, guardMenuEscape } from "./interaction.ts";

const props = defineProps<{
  item: MenuItem;
  groups: readonly ResolvedMenuGroup[];
  kind: "context" | "dropdown";
  path: readonly string[];
  indicators: boolean;
}>();
const emit = defineEmits<{ select: [path: readonly string[]] }>();
const open = ref(false);
const trigger = ref<{ $el: HTMLElement }>();
const content = ref<{ $el: HTMLElement }>();
const parts = computed(() => props.kind === "context"
  ? { Sub: ContextMenuSub, Trigger: ContextMenuSubTrigger, Content: ContextMenuSubContent, Portal: ContextMenuPortal }
  : { Sub: DropdownMenuSub, Trigger: DropdownMenuSubTrigger, Content: DropdownMenuSubContent, Portal: DropdownMenuPortal });
function close() {
  const element = trigger.value?.$el;
  if (element === document.activeElement || content.value?.$el.contains(document.activeElement)) {
    element?.closest<HTMLElement>('[role="menu"]')?.focus({ preventScroll: true });
  }
  open.value = false;
}
watch(() => props.item.disabled, (disabled) => {
  if (disabled) close();
});
watchEffect((cleanup) => {
  const element = trigger.value?.$el;
  const parent = element?.closest<HTMLElement>('[role="menu"]');
  if (!parent) return;
  const scroll = () => {
    if (!open.value || !element) return;
    const bounds = element.getBoundingClientRect();
    const viewport = parent.getBoundingClientRect();
    if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) close();
  };
  parent.addEventListener("scroll", scroll);
  cleanup(() => parent.removeEventListener("scroll", scroll));
});
</script>

<template>
  <component :is="parts.Sub" :open="open" @update:open="open = $event && !item.disabled">
    <component :is="parts.Trigger" ref="trigger" :key="!!item.disabled" class="menu-item" :disabled="item.disabled" :text-value="item.label">
      <span v-if="indicators" class="menu-item-indicator" aria-hidden="true">
        <span v-if="item.icon" :class="item.icon" />
      </span>
      <span class="menu-item-label" :title="item.label">{{ item.label }}</span>
      <svg class="menu-submenu-arrow" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
        <path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.2" />
      </svg>
    </component>
    <component :is="parts.Portal">
      <component :is="parts.Content" ref="content" class="popup-menu harness-menu harness-submenu" loop
        :aria-label="item.label" :collision-padding="8" :side-offset="-4" :align-offset="-4"
        @contextmenu.prevent @keydown.capture="guardMenuComposition" @escape-key-down="guardMenuEscape">
        <MenuGroups :groups="groups" :kind="kind" :path="path" @select="emit('select', $event)" />
      </component>
    </component>
  </component>
</template>
