<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, CompositeBar, IconLabel, IconButton. Adaptation: editor icons and close actions, preserving Dockview's native dragging. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, nextTick, ref, watchEffect } from "vue";
import type { IDockviewPanelHeaderProps } from "dockview-vue";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";

const props = defineProps<{ params: IDockviewPanelHeaderProps }>();
const workbench = useService(UiWorkbenchService);
const tabs = useService(UiTabsService);
const root = ref<HTMLElement>();
const isPrimary = computed(() => tabs.primaryPanelId.value === props.params.api.id);
const panel = computed(() => workbench.panels().find((panel) => panel.id === props.params.api.id));
const tabInstance = computed(() => tabs.get(props.params.api.id));
const tabRenderer = computed(() =>
  tabInstance.value ? tabs.getRenderer(tabInstance.value.descriptor) : undefined,
);
const tabIcon = computed(() => {
  if (panel.value?.icon) return panel.value.icon;
  const icon = tabRenderer.value?.icon;
  if (typeof icon === "function" && tabInstance.value) {
    return icon(tabInstance.value.descriptor);
  }
  if (typeof icon === "string") return icon;
  return "i-codicon-layout";
});
const title = ref(props.params.api.title);
watchEffect((onCleanup) => {
  const nextTitle =
    tabInstance.value?.title ??
    (panel.value?.primary ? panel.value.title : undefined) ??
    props.params.api.title;
  title.value = nextTitle;
  if (panel.value?.primary && props.params.api.title !== nextTitle) {
    props.params.api.setTitle(nextTitle);
  }
  const subscription = props.params.api.onDidTitleChange((event) => {
    title.value = event.title;
  });
  onCleanup(() => subscription.dispose());
});
watchEffect(() => {
  const dvTab = root.value?.closest<HTMLElement>(".dv-tab");
  if (!dvTab) return;
  dvTab.draggable = !isPrimary.value;
});
async function closeTab() {
  if (isPrimary.value) return;
  const previous = document.activeElement;
  const dockRoot = props.params.api.group.element.closest(".dv-dockview");
  props.params.api.close();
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
  ].find((element) => element.getClientRects().length && !element.closest("[inert]"));
  (
    input ??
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
    :title="title"
    @auxclick="middleClose"
    @dragstart="isPrimary && $event.preventDefault()"
  >
    <span class="workbench-tab-icon" :class="tabIcon" aria-hidden="true" />
    <span class="workbench-tab-title">{{ title }}</span>
    <IconButton
      v-if="!isPrimary"
      icon="i-codicon-close"
      :label="`Close ${title}`"
      @pointerdown.stop
      @mousedown.stop
      @keydown.stop
      @dblclick.stop
      @click.stop="closeTab"
    />
  </div>
</template>

<style scoped>
.workbench-tab {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 100%;
  min-width: 0;
}

.workbench-tab-icon {
  font-size: 15px;
}

.workbench-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workbench-tab :deep(.icon-button) {
  width: 20px;
  height: 20px;
  margin-left: 3px;
  font-size: 14px;
}
</style>
