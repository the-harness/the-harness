<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SidebarTitle, CompositeBar, Toolbar, Pane. Adaptation: Stateless pane composite part container; callers supply views, active view, and visibility. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, defineComponent, nextTick, provide, ref, shallowReactive, toValue, useId, watch } from "vue";
import { RovingFocusGroup, RovingFocusItem } from "reka-ui";
import { ActionMenu, IconButton } from "@harness/ui-components-base";
import { ViewProgressSlot, ViewVisibility, type ViewPartItem, type ViewSection } from "./types.ts";

const props = defineProps<{
  views: readonly ViewPartItem[];
  activeId: string | undefined;
  visible: boolean;
  partId: string;
  tabbed?: boolean;
  tabsAriaLabel?: string;
}>();
const emit = defineEmits<{
  select: [id: string];
  menu: [event: MouseEvent | KeyboardEvent, viewId: string];
}>();
defineSlots<{
  header?: () => unknown;
  footer?: () => unknown;
}>();

const active = computed(
  () => props.views.find((view) => view.id === props.activeId) ?? props.views[0],
);
const collapsedSections = shallowReactive(new Set<string>());
function soloSection(view: ViewPartItem): ViewSection | undefined {
  return !view.component && view.sections?.length === 1 ? view.sections[0] : undefined;
}
function toggleSection(sectionId: string) {
  if (collapsedSections.has(sectionId)) collapsedSections.delete(sectionId);
  else collapsedSections.add(sectionId);
}
const activeSolo = computed(() => (active.value ? soloSection(active.value) : undefined));
const activeTitle = computed(() => {
  if (!active.value) return undefined;
  const solo = activeSolo.value;
  if (!solo) return active.value.title;
  const soloTitle = solo.title.trim();
  if (soloTitle && soloTitle.toLowerCase() !== active.value.title.trim().toLowerCase()) {
    return `${active.value.title}: ${soloTitle}`;
  }
  return active.value.title;
});
const activeTitleActions = computed(() =>
  active.value?.titleActions?.length ? active.value.titleActions : activeSolo.value?.titleActions,
);
const header = ref<HTMLElement>();
const root = ref<HTMLElement>();
const id = useId();
const currentTabStop = ref<string>();
const hasTabs = computed(() => Boolean(props.tabbed) && props.views.length > 1);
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

const ViewScope = defineComponent({
  props: {
    isActive: { type: Boolean, required: true },
  },
  setup(slotProps, { slots }) {
    provide(
      ViewVisibility,
      computed(() => props.visible && slotProps.isActive),
    );
    return () => slots.default?.();
  },
});
</script>

<template>
  <section
    ref="root"
    class="workbench-view-part"
    :class="partId"
    role="region"
    :aria-label="active?.title"
    :data-workbench-part="partId"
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
        :aria-label="tabsAriaLabel ?? 'Views'"
      >
        <RovingFocusItem v-for="view in views" :key="view.id" :tab-stop-id="view.id" :active="view === active" as-child>
          <button
            :id="`${id}-tab-${view.id}`"
            type="button"
            role="tab"
            class="workbench-view-tab"
            :aria-selected="view === active"
            :aria-controls="`${id}-panel-${view.id}`"
            @click="emit('select', view.id)"
          >
            {{ view.title }}
          </button>
        </RovingFocusItem>
      </RovingFocusGroup>
      <h2 v-else class="workbench-view-title">{{ activeTitle }}</h2>
      <ViewProgressSlot v-if="active" :view-id="active.id" />
      <ViewProgressSlot v-if="activeSolo" :view-id="activeSolo.id" />
      <RovingFocusGroup
        v-if="activeTitleActions?.length"
        :key="activeSolo ? `${active!.id}:${activeSolo.id}` : active!.id"
        orientation="horizontal"
        class="view-title-actions"
        role="toolbar"
        :aria-label="`${activeTitle} actions`"
      >
        <RovingFocusItem v-for="action in activeTitleActions" :key="action.id" as-child>
          <ActionMenu
            v-if="'menu' in action"
            class="icon-button"
            :label="action.title"
            :groups="toValue(action.menu)"
          >
            <span :class="action.icon" aria-hidden="true" />
          </ActionMenu>
          <IconButton
            v-else
            :button-ref="action.buttonRef"
            :icon="action.icon"
            :label="action.title"
            :active="toValue(action.active)"
            :aria-pressed="toValue(action.active)"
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
        :class="{ 'with-sections': Boolean(view.sections?.length) }"
      >
        <ViewScope v-if="mountedViews.has(view.id)" :is-active="view === active">
          <component :is="soloSection(view)!.component" v-if="soloSection(view)" />
          <template v-else>
            <component :is="view.component" v-if="view.component" />
            <section
              v-for="section in view.sections"
              :key="section.id"
              class="view-section"
              :class="{ 'is-collapsed': collapsedSections.has(section.id) }"
              :aria-label="section.title"
            >
              <header class="view-section-header">
                <button
                  type="button"
                  class="view-section-toggle"
                  :aria-expanded="!collapsedSections.has(section.id)"
                  @click="toggleSection(section.id)"
                >
                  <span
                    class="view-section-chevron"
                    :class="collapsedSections.has(section.id) ? 'i-codicon-chevron-right' : 'i-codicon-chevron-down'"
                    aria-hidden="true"
                  />
                  <span class="view-section-title" :title="section.title">{{ section.title }}</span>
                </button>
                <ViewProgressSlot :view-id="section.id" />
                <RovingFocusGroup
                  v-if="section.titleActions?.length"
                  orientation="horizontal"
                  class="view-title-actions"
                  role="toolbar"
                  :aria-label="`${section.title} actions`"
                >
                  <RovingFocusItem v-for="action in section.titleActions" :key="action.id" as-child>
                    <ActionMenu
                      v-if="'menu' in action"
                      class="icon-button"
                      :label="action.title"
                      :groups="toValue(action.menu)"
                    >
                      <span :class="action.icon" aria-hidden="true" />
                    </ActionMenu>
                    <IconButton
                      v-else
                      :button-ref="action.buttonRef"
                      :icon="action.icon"
                      :label="action.title"
                      :active="toValue(action.active)"
                      :aria-pressed="toValue(action.active)"
                      @click.stop="action.run()"
                    />
                  </RovingFocusItem>
                </RovingFocusGroup>
              </header>
              <div v-if="!collapsedSections.has(section.id)" class="view-section-content">
                <component :is="section.component" />
              </div>
            </section>
          </template>
        </ViewScope>
      </div>
    </div>
    <slot name="footer" />
  </section>
</template>

<style scoped>
.workbench-view-part {
  --view-gutter-start: 20px;
  --view-gutter-end: 12px;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--bg);
}

.workbench-view-part.left,
.workbench-view-part.primary {
  background: var(--surface);
}

.workbench-view-part.below,
.workbench-view-part.panel {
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
  padding: 0 8px 0 var(--view-gutter-start);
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

.workbench-view-content.with-sections {
  display: flex;
  flex-direction: column;
  overflow: auto;
}

.view-section {
  display: flex;
  flex-direction: column;
  flex: 1 0 auto;
  min-height: 0;
  min-width: 0;
}

.view-section.is-collapsed {
  flex: 0 0 auto;
}

.view-section-header {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 22px;
  flex-shrink: 0;
  padding: 0 8px 0 4px;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  color: var(--vscode-sideBarSectionHeader-foreground, var(--fg));
  background: var(--vscode-sideBarSectionHeader-background, transparent);
  border-top: 1px solid var(--vscode-sideBarSectionHeader-border, var(--border));
}

.view-section-header:hover {
  background: var(--hover);
}

.view-section-toggle {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 22px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-transform: inherit;
  text-align: left;
  cursor: pointer;
}

.view-section-toggle:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.view-section-chevron {
  flex-shrink: 0;
  font-size: 14px;
}

.view-section-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.view-section-content {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.view-section-header .view-title-actions :deep(button) {
  width: 20px;
  height: 20px;
  min-height: 20px;
  border-radius: 3px;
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
  width: 22px;
  height: 22px;
  min-height: 22px;
  padding: 0;
  font-size: 16px;
  border-radius: 4px;
}
</style>
