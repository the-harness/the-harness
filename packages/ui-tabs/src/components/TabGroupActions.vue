<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, Toolbar, Menu. Adaptation: Editor group title actions and a keyboard-accessible editor list beside Dockview's native tab strip. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, toValue } from "vue";
import { RovingFocusGroup, RovingFocusItem } from "reka-ui";
import type { IDockviewHeaderActionsProps } from "dockview-vue";
import { ActionMenu, IconButton } from "@harness/ui-components-base";
import type { ViewTitleAction } from "@harness/ui-components-view";
import { useService } from "@harness/ui-di";
import { MenuAction, type ResolvedMenuGroup } from "@harness/ui-menu";
import { UiTabsService } from "../tabs.ts";
import { PRIMARY_PANEL_ID } from "../types.ts";

const props = defineProps<{ params: IDockviewHeaderActionsProps }>();
const tabs = useService(UiTabsService);
const activeId = computed(() => props.params.activePanel?.id);
const activeTab = computed(() => (activeId.value ? tabs.get(activeId.value) : undefined));
const isPrimaryActive = computed(() => activeId.value === PRIMARY_PANEL_ID);
const actions = computed<ViewTitleAction[]>(() => [
  ...((activeTab.value
    ? tabs.getRenderer(activeTab.value.descriptor)?.titleActions
    : isPrimaryActive.value
      ? tabs.primaryView.value?.titleActions
      : undefined) ?? []),
  ...tabs.hooks.titleActions.run(activeTab.value?.descriptor, () => []),
]);
const activeTitle = computed(
  () =>
    activeTab.value?.title ??
    (isPrimaryActive.value ? (tabs.primaryView.value?.title ?? "Welcome") : undefined) ??
    props.params.activePanel?.title ??
    "Editor",
);
const editorGroups = computed<ResolvedMenuGroup[]>(() => [{
  id: "editors",
  items: props.params.panels.map((panel) => ({
    item: new MenuAction({
      id: panel.id,
      label: tabs.get(panel.id)?.title ??
        (panel.id === PRIMARY_PANEL_ID ? (tabs.primaryView.value?.title ?? "Welcome") : undefined) ??
        panel.title ?? panel.id,
      type: "radio",
      checked: panel.id === activeId.value,
      run: () => tabs.reveal(panel.id),
    }),
  })),
}]);
</script>

<template>
  <div v-if="actions.length || params.panels.length > 1" class="workbench-editor-actions">
    <RovingFocusGroup
      :key="activeId"
      orientation="horizontal"
      class="view-title-actions"
      role="toolbar"
      :aria-label="`${activeTitle} actions`"
      @pointerdown.stop
      @mousedown.stop
      @dblclick.stop
    >
      <RovingFocusItem v-if="params.panels.length > 1" as-child>
        <ActionMenu class="icon-button workbench-editor-list" label="Open editors" :groups="editorGroups">
          <span class="i-codicon-chevron-down" aria-hidden="true" />
        </ActionMenu>
      </RovingFocusItem>
      <RovingFocusItem v-for="action in actions" :key="action.id" as-child
        ><ActionMenu v-if="'menu' in action" class="icon-button" :label="action.title" :groups="toValue(action.menu)">
          <span :class="action.icon" aria-hidden="true" />
        </ActionMenu><IconButton
          v-else
          :button-ref="action.buttonRef"
          :icon="action.icon"
          :label="action.title"
          :active="toValue(action.active)"
          :aria-pressed="toValue(action.active)"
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
