<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: TreeView, ActionBar
  Adaptation: Render row inline actions with one Tab stop, horizontal keyboard
  navigation and Escape returning to the owning tree row.
-->
<script setup lang="ts">
import { IconButton } from "@harness/ui-components-base";
import { computed, ref } from "vue";
import type { TreeAction } from "./types";

const props = defineProps<{ actions: readonly TreeAction[]; label: string; tabbable: boolean }>();
const emit = defineEmits<{ action: [action: TreeAction]; cancel: [] }>();
const root = ref<HTMLElement>();
const activeId = ref<string>();
const tabId = computed(() => (
  props.actions.find((action) => action.id === activeId.value && !action.disabled) ??
  props.actions.find((action) => !action.disabled)
)?.id);

function keydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    emit("cancel");
    return;
  }
  const buttons = [...(root.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  if (!buttons.length) return;
  let index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  switch (event.key) {
    case "ArrowLeft":
      index = (index - 1 + buttons.length) % buttons.length;
      break;
    case "ArrowRight":
      index = (index + 1) % buttons.length;
      break;
    case "Home":
      index = 0;
      break;
    case "End":
      index = buttons.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
  buttons[index]?.focus();
}
</script>
<template>
  <div ref="root" class="actions" role="toolbar" :aria-label="`Actions for ${props.label}`" @keydown="keydown">
    <IconButton
      v-for="item in props.actions"
      :key="item.id"
      :icon="item.icon"
      :label="item.label"
      :disabled="item.disabled"
      :tabindex="tabbable && item.id === tabId ? 0 : -1"
      @focus="activeId = item.id"
      @click.stop="emit('action', item)"
    />
  </div>
</template>
