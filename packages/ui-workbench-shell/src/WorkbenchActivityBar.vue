<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: ActivityBar, CompositeBar. Adaptation: Harness view navigation; horizontal placement and click behavior follow VS Code 1f8d8b21a2e98baccf533e6f453156b0a323ea84 sidebarPart.ts and paneCompositeBar.ts. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from "vue";
import { RovingFocusGroup, RovingFocusItem } from "reka-ui";

const props = defineProps<{
  position: "default" | "top" | "bottom";
  side: "left" | "right";
  views: readonly { readonly id: string; readonly title: string; readonly icon: string }[];
  visible: ReadonlySet<string>;
}>();
defineEmits<{ activate: [id: string, keyboard: boolean] }>();

const group = useTemplateRef<InstanceType<typeof RovingFocusGroup>>("group");
function selectedItem() {
  return group.value?.getItems().find(({ ref }) => props.visible.has(ref.dataset.viewId ?? ""));
}
function focus(id?: string) {
  const item = group.value?.getItems().find(({ ref }) => id && ref.dataset.viewId === id);
  (item ?? selectedItem() ?? group.value?.getItems()[0])?.ref.focus();
}
defineExpose({ focus });

watch(() => props.views.map((view) => view.id), async (ids) => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !group.value?.getItems().some(({ ref }) => ref === focused)) return;
  if (!focused.dataset.viewId || ids.includes(focused.dataset.viewId)) return;
  await nextTick();
  if (!focused.isConnected && document.activeElement === document.body) focus();
});
watch([() => props.views.find((view) => props.visible.has(view.id))?.id, group], () => {
  selectedItem()?.ref.scrollIntoView({ block: "nearest", inline: "nearest" });
}, { flush: "post" });
</script>

<template>
  <RovingFocusGroup
    ref="group"
    as="nav"
    :loop="position !== 'default'"
    :orientation="position === 'default' ? 'vertical' : 'horizontal'"
    class="activity-bar"
    :class="[side, position, { horizontal: position !== 'default' }]"
    aria-label="Workbench views"
    @pointerdown.stop
    @mousedown.stop
    @dblclick.stop
  >
    <RovingFocusItem v-for="view in views" :key="view.id" :active="visible.has(view.id)" as-child>
      <button
        type="button"
        :data-view-id="view.id"
        :aria-label="view.title"
        :title="view.title"
        :class="{ active: visible.has(view.id) }"
        :aria-expanded="visible.has(view.id)"
        @click="$emit('activate', view.id, $event.detail === 0)"
      >
        <span :class="view.icon" aria-hidden="true" />
      </button>
    </RovingFocusItem>
    <slot />
  </RovingFocusGroup>
</template>

<style scoped>
.activity-bar {
  width: 48px;
  flex-shrink: 0;
  overflow: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border-right: 1px solid var(--border);
}

.activity-bar.right {
  border-right: 0;
  border-left: 1px solid var(--border);
}

.activity-bar > :deep(button) {
  position: relative;
  flex-shrink: 0;
  display: grid;
  place-content: center;
  height: 48px;
  width: 100%;
  font-size: 23px;
  color: var(--muted);
}

.activity-bar > :deep(button:hover),
.activity-bar > :deep(button.active),
.activity-bar > :deep(button[data-state="open"]) {
  color: var(--strong);
}

.activity-bar > :deep(button[data-state="open"]) {
  background: var(--hover);
}

.activity-bar > :deep(button.active:before) {
  content: "";
  position: absolute;
  left: 0;
  height: 100%;
  width: 2px;
  top: 0;
  background: var(--activity-border);
}

.activity-bar.right > :deep(button.active:before) {
  left: auto;
  right: 0;
}

.activity-bar.horizontal {
  flex-direction: row;
  align-items: center;
  width: 100%;
  height: 35px;
  min-height: 35px;
  padding-inline: 6px;
  border: 0;
  gap: 2px;
}

.activity-bar.horizontal > :deep(button) {
  width: 26px;
  height: 35px;
  font-size: 16px;
}

.activity-bar.horizontal > :deep(button.active:before) {
  left: 2px;
  right: 2px;
  top: auto;
  bottom: 1px;
  width: auto;
  height: 1px;
}

.activity-bar.bottom > :deep(button.active:before) {
  top: 3px;
  bottom: auto;
}

.activity-bar.horizontal > :deep(button.active:focus-visible) {
  outline: none;
}

.activity-bar.horizontal > :deep(button.active:focus-visible:before) {
  height: 2px;
  background: var(--selection-border);
}

@media (max-width: 600px) {
  .activity-bar:not(.horizontal) {
    width: 40px;
  }

  .activity-bar:not(.horizontal) > :deep(button) {
    height: 44px;
    font-size: 21px;
  }
}
</style>
