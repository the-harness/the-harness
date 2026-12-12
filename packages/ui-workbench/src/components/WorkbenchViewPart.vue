<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SidebarTitle, CompositeBar, Toolbar. Adaptation: One pane composite part per view location; the composite bar only switches the views opened in that part. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, defineComponent, h, nextTick, provide, ref, shallowReactive, useId, watch, type Component, type PropType } from "vue";
import { RovingFocusGroup, RovingFocusItem } from "reka-ui";
import { ActionMenu, IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import {
  UiWorkbenchService,
  ViewProgressSlot,
  WorkbenchPanelVisibility,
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
const header = ref<HTMLElement>();
const root = ref<HTMLElement>();
const id = useId();
const currentTabStop = ref<string>();
const hasTabs = computed(() => props.part !== "right" && views.value.length > 1);
const mountedViews = shallowReactive(new Set<string>());
watch(active, async () => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !root.value?.contains(focused) ||
    !focused.closest(".workbench-view-content, .view-title-actions")) return;
  await nextTick();
  if (document.activeElement === focused && focused.getClientRects().length && !focused.closest("[inert]")) return;
  if (document.activeElement !== focused && document.activeElement !== document.body) return;
  const content = document.getElementById(`${id}-panel-${active.value?.id}`);
  const target = [...(content?.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]), textarea, select, button, a[href], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]',
  ) ?? [])].find((element) => element.getClientRects().length &&
    !element.closest("[inert]") && !element.matches(':disabled, [aria-disabled="true"]'));
  (target ?? root.value)?.focus();
});
watch(
  active,
  () => {
    header.value
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  },
  { flush: "post" },
);
watch(
  active,
  (view) => {
    if (view) mountedViews.add(view.id);
    currentTabStop.value = view?.id;
  },
  { immediate: true },
);

function openMenu(event: MouseEvent | KeyboardEvent) {
  if (active.value) emit("menu", event, active.value.id);
}

const ViewSlot = defineComponent({
  props: {
    component: { type: [Object, Function] as PropType<Component>, required: true },
    isActive: { type: Boolean, required: true },
  },
  setup(slotProps) {
    provide(
      WorkbenchPanelVisibility,
      computed(() => workbench.parts[props.part].visible && slotProps.isActive),
    );
    return () => h(slotProps.component);
  },
});
</script>

<template>
  <section
    ref="root"
    class="workbench-view-part"
    :class="part"
    role="region"
    :aria-label="active?.title"
    :data-workbench-part="part"
    tabindex="-1"
  >
    <slot name="header" />
    <header
      ref="header"
      class="workbench-view-header"
      :data-view-id="active?.id"
      @mousedown.right.prevent
      @contextmenu="openMenu"
      @keydown="openMenu"
    >
      <RovingFocusGroup
        v-if="hasTabs"
        v-model:current-tab-stop-id="currentTabStop"
        orientation="horizontal"
        class="workbench-view-tabs"
        role="tablist"
        :aria-label="part === 'below' ? 'Panel views' : 'Sidebar views'"
      >
        <RovingFocusItem v-for="view in views" :key="view.id" :tab-stop-id="view.id" :active="view === active" as-child>
          <button
            :id="`${id}-tab-${view.id}`"
            type="button"
            role="tab"
            class="workbench-view-tab"
            :aria-selected="view === active"
            :aria-controls="`${id}-panel-${view.id}`"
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
        :id="`${id}-panel-${view.id}`"
        :role="hasTabs ? 'tabpanel' : undefined"
        :aria-labelledby="hasTabs ? `${id}-tab-${view.id}` : undefined"
        class="workbench-view-content"
      >
        <ViewSlot v-if="mountedViews.has(view.id)" :component="view.component" :is-active="view === active" />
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
  background: var(--vscode-panel-background, var(--bg));
  --view-tab-active-foreground: var(--vscode-panelTitle-activeForeground, var(--strong));
  --view-tab-inactive-foreground: var(--vscode-panelTitle-inactiveForeground, var(--muted));
  --view-tab-active-border: var(--vscode-panelTitle-activeBorder, var(--panel-active-border));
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
  flex: 1;
  min-width: 80px;
  margin-left: -10px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
}

.workbench-view-tab {
  flex-shrink: 0;
  position: relative;
  height: 100%;
  padding: 0 10px;
  color: var(--view-tab-inactive-foreground, var(--muted));
  font-size: 11px;
  text-transform: uppercase;
  white-space: nowrap;
}

.workbench-view-tab:hover,
.workbench-view-tab[aria-selected="true"] {
  color: var(--view-tab-active-foreground, var(--strong));
}

.workbench-view-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  bottom: 6px;
  height: 1px;
  background: var(--view-tab-active-border, var(--panel-active-border));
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
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  pointer-events: auto;
}

.view-title-actions :deep(button) {
  flex-shrink: 0;
}
</style>
