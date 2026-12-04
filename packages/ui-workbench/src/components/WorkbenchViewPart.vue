<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SidebarTitle, CompositeBar, Toolbar. Adaptation: One pane composite part per view location; the composite bar only switches the views opened in that part. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, shallowReactive, watch } from "vue";
import { RovingFocusGroup, RovingFocusItem } from "reka-ui";
import { ActionMenu, IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import {
  UiWorkbenchService,
  ViewProgressSlot,
  viewPartOf,
  type ViewPartId,
} from "@harness/ui-workbench";

const props = defineProps<{ part: ViewPartId }>();
const emit = defineEmits<{ menu: [event: MouseEvent | KeyboardEvent, viewId: string] }>();
const workbench = useService(UiWorkbenchService);
const views = computed(() => {
  const definitions = workbench.panels();
  return workbench.parts[props.part].views.flatMap((id) =>
    definitions.filter((view) => view.id === id && viewPartOf(view) === props.part),
  );
});
const active = computed(
  () => views.value.find((view) => view.id === workbench.parts[props.part].active) ?? views.value[0],
);
const mountedViews = shallowReactive(new Set<string>());
watch(
  active,
  (view) => {
    if (view) mountedViews.add(view.id);
  },
  { immediate: true },
);

function openMenu(event: MouseEvent | KeyboardEvent) {
  if (active.value) emit("menu", event, active.value.id);
}
</script>

<template>
  <section
    class="workbench-view-part"
    :class="part"
    role="region"
    :aria-label="active?.title"
    :data-workbench-part="part"
  >
    <slot name="header" />
    <header
      class="workbench-view-header"
      :data-view-id="active?.id"
      @mousedown.right.prevent
      @contextmenu="openMenu"
      @keydown="openMenu"
    >
      <RovingFocusGroup
        v-if="part !== 'right' && views.length > 1"
        orientation="horizontal"
        class="workbench-view-tabs"
        role="tablist"
      >
        <RovingFocusItem v-for="view in views" :key="view.id" as-child>
          <button
            type="button"
            role="tab"
            class="workbench-view-tab"
            :aria-selected="view === active"
            @click="workbench.open(view.id)"
          >
            {{ view.title }}
          </button>
        </RovingFocusItem>
      </RovingFocusGroup>
      <h2 v-else class="workbench-view-title">{{ active?.title }}</h2>
      <ViewProgressSlot v-if="active" :view-id="active.id" />
      <RovingFocusGroup
        v-if="active?.titleActions?.length"
        :key="active.id"
        orientation="horizontal"
        class="view-title-actions"
        role="toolbar"
        :aria-label="`${active.title} actions`"
        @keydown.stop
      >
        <RovingFocusItem v-for="action in active.titleActions" :key="action.id" as-child>
          <ActionMenu
            v-if="'menu' in action"
            class="icon-button"
            :label="action.title"
            :groups="action.menu()"
          >
            <span :class="action.icon" aria-hidden="true" />
          </ActionMenu>
          <IconButton
            v-else
            :button-ref="action.buttonRef"
            :icon="action.icon"
            :label="action.title"
            :active="action.isActive?.()"
            :aria-pressed="action.isActive?.()"
            @click.stop="action.run()"
          />
        </RovingFocusItem>
      </RovingFocusGroup>
    </header>
    <div class="workbench-view-body">
      <div
        v-for="view in views"
        v-show="view === active"
        :key="view.id"
        class="workbench-view-content"
      >
        <component :is="view.component" v-if="mountedViews.has(view.id)" />
      </div>
    </div>
    <slot name="footer" />
  </section>
</template>

<style scoped>
.workbench-view-part {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--bg);
}

.workbench-view-part.left {
  background: var(--surface);
}

.workbench-view-part.below {
  border-top: 1px solid var(--border);
}

.workbench-view-header {
  position: relative;
  display: flex;
  align-items: center;
  flex: 0 0 35px;
  height: 35px;
  padding: 0 8px 0 20px;
  gap: 8px;
}

.workbench-view-tabs {
  display: flex;
  align-items: center;
  height: 100%;
  min-width: 0;
  margin-left: -10px;
  overflow: hidden;
}

.workbench-view-tab {
  position: relative;
  height: 100%;
  padding: 0 10px;
  color: var(--muted);
  font-size: 11px;
  text-transform: uppercase;
  white-space: nowrap;
}

.workbench-view-tab:hover,
.workbench-view-tab[aria-selected="true"] {
  color: var(--strong);
}

.workbench-view-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  bottom: 6px;
  height: 1px;
  background: var(--panel-active-border);
  left: 10px;
  right: 10px;
}

.workbench-view-tab:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.workbench-view-body {
  position: relative;
  flex: 1;
  min-height: 0;
}

.workbench-view-content {
  height: 100%;
  min-height: 0;
}

.workbench-view-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin: 0;
  color: var(--fg);
  font-size: 11px;
  font-weight: 400;
  text-transform: uppercase;
}

.view-title-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  pointer-events: auto;
}
</style>
