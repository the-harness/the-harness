<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, CompositeBar, IconLabel, IconButton. Adaptation: editor icons, selected-tab close focus, guarded native keyboard commands and touch close targets, preserving Dockview's native dragging and sizing nonempty tab icons independently of their renderer. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, nextTick, ref, watchEffect } from "vue";
import type { IDockviewPanelHeaderProps } from "dockview-vue";
import { IconButton } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiFileDecorationsService } from "@harness/ui-file-decorations";
import { UiTabsService } from "../tabs.ts";
import { DegradedTabDescriptor, PRIMARY_PANEL_ID } from "../types.ts";

const props = defineProps<{ params: IDockviewPanelHeaderProps }>();
const tabs = useService(UiTabsService);
const fileDecorations = useOptionalService(UiFileDecorationsService);
const root = ref<HTMLElement>();
const isPrimary = computed(() => props.params.api.id === PRIMARY_PANEL_ID);
const tabInstance = computed(() => tabs.get(props.params.api.id));
const tabRenderer = computed(() =>
  tabInstance.value ? tabs.getRenderer(tabInstance.value.descriptor) : undefined,
);
const tabIcon = computed(() => {
  if (isPrimary.value) return tabs.primaryView.value?.icon ?? "i-codicon-sparkle";
  const icon = tabRenderer.value?.icon;
  if (typeof icon === "function" && tabInstance.value) {
    return icon(tabInstance.value.descriptor);
  }
  if (typeof icon === "string") return icon;
  if (tabInstance.value?.descriptor instanceof DegradedTabDescriptor) return "i-codicon-warning";
  return "i-codicon-layout";
});
const decoration = computed(() => {
  const resource = tabInstance.value?.resource;
  return resource ? fileDecorations?.get(resource, false, "tab") : undefined;
});
const title = ref(props.params.api.title);
const isSelected = ref(props.params.api.isVisible);
watchEffect((onCleanup) => {
  isSelected.value = props.params.api.isVisible;
  const subscription = props.params.api.onDidVisibilityChange((event) => {
    isSelected.value = event.isVisible;
  });
  onCleanup(() => subscription.dispose());
});
watchEffect((onCleanup) => {
  const api = props.params.api;
  const tab = tabInstance.value;
  const primaryTitle =
    !tab && isPrimary.value ? (tabs.primaryView.value?.title ?? "Welcome") : undefined;
  if (primaryTitle !== undefined && primaryTitle !== api.title) {
    api.setTitle(primaryTitle);
  }
  title.value = tab?.title ?? primaryTitle ?? api.title;
  const subscription = api.onDidTitleChange((event) => {
    title.value = event.title;
  });
  onCleanup(() => subscription.dispose());
});
watchEffect((onCleanup) => {
  const dvTab = root.value?.closest<HTMLElement>(".dv-tab");
  if (!dvTab) return;
  dvTab.draggable = !isPrimary.value;
  const keydown = (event: KeyboardEvent) => {
    if (event.target !== dvTab || ![
      "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "Delete", "Backspace",
    ].includes(event.key)) return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      event.stopPropagation();
      return;
    }
    if (isPrimary.value && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  dvTab.addEventListener("keydown", keydown, true);
  onCleanup(() => dvTab.removeEventListener("keydown", keydown, true));
}, { flush: "post" });
async function closeTab() {
  if (isPrimary.value) return;
  const previous = document.activeElement;
  const dockRoot = props.params.api.group.element.closest(".dv-dockview");
  tabs.close(props.params.api.id);
  await nextTick();
  if (!previous || previous.isConnected || document.activeElement !== document.body) return;
  const group = props.params.containerApi.activePanel?.group;
  const content = group?.api.isVisible
    ? group.element.querySelector<HTMLElement>(".dv-content-container")
    : undefined;
  const input = [
    ...(content?.querySelectorAll<HTMLElement>(
      'textarea, input:not([type="hidden"]), [contenteditable="true"]',
    ) ?? []),
  ].find((element) =>
    element.getClientRects().length && !element.closest("[inert]") && !element.matches(":disabled"),
  );
  const action = [
    ...(content?.querySelectorAll<HTMLElement>('button, select, a[href], [tabindex]:not([tabindex="-1"])') ?? []),
  ].find((element) =>
    element.getClientRects().length && !element.closest("[inert]") &&
    !element.matches(':disabled, [aria-disabled="true"]'),
  );
  (
    input ??
    action ??
    content ??
    dockRoot?.querySelector<HTMLElement>(".dv-watermark-container button, .watermark button")
  )?.focus();
}

function middleClose(event: MouseEvent) {
  if (isPrimary.value || event.button !== 1) return;
  event.preventDefault();
  event.stopPropagation();
  void closeTab();
}
</script>

<template>
  <div
    ref="root"
    class="workbench-tab"
    :data-tab-id="params.api.id"
    :data-primary-tab="isPrimary ? 'true' : undefined"
    :title="[title, decoration?.tooltip].filter(Boolean).join('\n')"
    @auxclick="middleClose"
    @dragstart="isPrimary && $event.preventDefault()"
  >
    <span v-if="tabIcon" class="workbench-tab-icon" :class="tabIcon" aria-hidden="true" />
    <span class="workbench-tab-title" :style="{ color: decoration?.color }">{{ title }}</span>
    <span v-if="decoration?.badge" class="workbench-tab-badge" :style="{ color: decoration.badgeColor ?? decoration.color }">{{ decoration.badge }}</span>
    <IconButton
      v-if="!isPrimary"
      icon="i-codicon-close"
      :label="`Close ${title}`"
      :tabindex="isSelected ? 0 : -1"
      @pointerdown.stop
      @mousedown.stop
      @dblclick.stop
      @click.stop="closeTab"
    />
  </div>
</template>

<style scoped>
.workbench-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 100%;
  min-width: 0;
  max-width: 220px;
  padding: 0 4px 0 8px;
}

.workbench-tab[data-primary-tab="true"] {
  padding: 0 8px;
}

.workbench-tab-icon {
  display: inline-block;
  width: 1em;
  height: 1em;
  flex-shrink: 0;
  font-size: 15px;
}

.workbench-tab-badge {
  flex-shrink: 0;
  font-size: 11px;
}

.workbench-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workbench-tab :deep(.icon-button) {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  margin-left: -2px;
  font-size: 14px;
}

@media (pointer: coarse) {
  .workbench-tab :deep(.icon-button) {
    width: 28px;
    height: 28px;
    margin-left: 0;
  }
}
</style>
