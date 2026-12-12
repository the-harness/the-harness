<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, Toolbar. Adaptation: Editor group title actions beside Dockview's native tab strip. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed } from "vue";
import { RovingFocusGroup, RovingFocusItem } from "reka-ui";
import type { IDockviewHeaderActionsProps } from "dockview-vue";
import { ActionMenu, IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiTabsService, UiWorkbenchService, type PanelTitleAction } from "@harness/ui-workbench";

const props = defineProps<{ params: IDockviewHeaderActionsProps }>();
const workbench = useService(UiWorkbenchService);
const tabs = useService(UiTabsService);
const activeId = computed(() => props.params.activePanel?.id);
const activeTab = computed(() => (activeId.value ? tabs.get(activeId.value) : undefined));
const activePanel = computed(() =>
  workbench.panels().find((definition) => definition.id === activeId.value),
);
const actions = computed<PanelTitleAction[]>(() => [
  ...((activeTab.value && tabs.getRenderer(activeTab.value.descriptor)?.titleActions) ??
    activePanel.value?.titleActions ??
    []),
  ...workbench.getEditorTitleActions(activeTab.value?.descriptor),
]);
</script>

<template>
  <div v-if="actions.length" class="workbench-editor-actions">
    <RovingFocusGroup
      :key="activePanel?.id"
      orientation="horizontal"
      class="view-title-actions"
      role="toolbar"
      :aria-label="`${activeTab?.title ?? activePanel?.title ?? 'Editor'} actions`"
      @pointerdown.stop
      @mousedown.stop
      @dblclick.stop
    >
      <RovingFocusItem v-for="action in actions" :key="action.id" as-child
        ><ActionMenu v-if="'menu' in action" class="icon-button" :label="action.title" :groups="action.menu()">
          <span :class="action.icon" aria-hidden="true" />
        </ActionMenu><IconButton
          v-else
          :button-ref="action.buttonRef"
          :icon="action.icon"
          :label="action.title"
          :active="action.isActive?.()"
          :aria-pressed="action.isActive?.()"
          @click.stop="action.run()"
      /></RovingFocusItem>
    </RovingFocusGroup>
  </div>
</template>

<style scoped>
.workbench-editor-actions {
  display: flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  height: 100%;
  padding-right: 8px;
}

.view-title-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.view-title-actions :deep(button) {
  flex-shrink: 0;
}
</style>
