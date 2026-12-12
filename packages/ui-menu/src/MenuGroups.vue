<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Menu. Adaptation: shared reactive rows and submenus, with Reka navigation and pointer grace. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed } from "vue";
import {
  DropdownMenuItem, DropdownMenuSeparator,
  ContextMenuItem, ContextMenuSeparator,
} from "reka-ui";
import SubmenuGroups from "./SubmenuGroups.vue";
import { MenuAction, type ResolvedMenuGroup } from "./menu.ts";

const props = defineProps<{
  groups: readonly ResolvedMenuGroup[];
  kind: "context" | "dropdown";
  path?: readonly string[];
}>();
const emit = defineEmits<{ select: [path: readonly string[]] }>();
const parts = computed(() => props.kind === "context"
  ? { Item: ContextMenuItem, Separator: ContextMenuSeparator }
  : { Item: DropdownMenuItem, Separator: DropdownMenuSeparator });
const indicators = computed(() => props.groups.some((group) => group.items.some(({ item }) =>
  item.icon || (item instanceof MenuAction && (item.type === "checkbox" || item.type === "radio")))));
const pathFor = (groupId: string, id: string) => [...(props.path ?? []), groupId, id];
let pressed: { groupId: string; item: MenuAction; enabled: boolean } | undefined;
function select(event: Event, groupId: string, item: MenuAction) {
  const owner = pressed;
  pressed = undefined;
  if (owner?.groupId === groupId && owner.item.id === item.id && (!owner.enabled || owner.item.run !== item.run)) {
    event.preventDefault();
    return;
  }
  emit("select", pathFor(groupId, item.id));
}
</script>

<template>
  <template v-for="(group, index) in groups" :key="group.id">
    <component :is="parts.Separator" v-if="index > 0" class="menu-separator" />
    <template v-for="{ item, groups: submenuGroups } in group.items" :key="item.id">
      <SubmenuGroups v-if="submenuGroups" :item="item" :groups="submenuGroups" :kind="kind"
        :path="pathFor(group.id, item.id)" :indicators="indicators" @select="emit('select', $event)" />
      <component :is="parts.Item" v-else-if="item instanceof MenuAction" class="menu-item" :class="{ danger: item.danger }"
        :disabled="item.disabled" :text-value="item.label"
        :role="item.type === 'checkbox' ? 'menuitemcheckbox' : item.type === 'radio' ? 'menuitemradio' : 'menuitem'"
        :aria-checked="item.type === 'checkbox' || item.type === 'radio' ? !!item.checked : undefined"
        @pointerdown.capture="pressed = { groupId: group.id, item, enabled: !item.disabled }"
        @pointercancel="pressed = undefined" @keydown.capture="pressed = undefined"
        @select="select($event, group.id, item)">
        <span v-if="indicators" class="menu-item-indicator" aria-hidden="true">
          <svg v-if="item.checked" viewBox="0 0 16 16" width="16" height="16">
            <path d="m3 8 3 3 7-7" fill="none" stroke="currentColor" stroke-width="1.4" />
          </svg>
          <span v-else-if="item.icon && item.type !== 'checkbox' && item.type !== 'radio'" :class="item.icon" />
        </span>
        <span class="menu-item-label" :title="item.label">{{ item.label }}</span>
        <kbd v-if="item.shortcut?.formatted.value" :title="item.shortcut.formatted.value" aria-hidden="true">{{ item.shortcut.formatted.value }}</kbd>
      </component>
    </template>
  </template>
</template>
