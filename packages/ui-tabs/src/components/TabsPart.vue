<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import {
  DockviewVue,
  themeDark,
  type DockviewApi,
  type DockviewReadyEvent,
} from "dockview-vue";
import { ContextMenu } from "@harness/ui-components-base";
import { ScopeProvider, useService } from "@harness/ui-di";
import type { TabMenuContext } from "../menus.ts";
import { attachDockSashBehavior } from "../sash.ts";
import { UiTabsService } from "../tabs.ts";
import PanelHost from "../panels/PanelHost.vue";
import TabGroupActions from "./TabGroupActions.vue";
import TabHeader from "./TabHeader.vue";

const props = defineProps<{
  inert?: boolean;
  disableAutoResizing?: boolean;
  afterClose?: () => void;
}>();

const emit = defineEmits<{
  ready: [event: DockviewReadyEvent];
  focusin: [event: FocusEvent];
}>();

const tabs = useService(UiTabsService);
const exclusiveTab = computed(() =>
  tabs.activeTab.value?.exclusive ? tabs.activeTab.value : undefined,
);
const exclusiveRenderer = computed(() =>
  exclusiveTab.value ? tabs.getRenderer(exclusiveTab.value.descriptor) : undefined,
);
const root = ref<HTMLElement>();
let dock: DockviewApi | undefined;

const dockTheme = { ...themeDark, name: "harness", className: "dockview-theme-harness" };

const tabContext = shallowRef<TabMenuContext>();
const tabMenu = ref<InstanceType<typeof ContextMenu>>();
const tabMenuGroups = computed(() => {
  const context = tabContext.value;
  void tabs.groups.value;
  if (!context || !dock?.getPanel(context.tabId)) return [];
  return tabs.menu.resolve(context);
});

function isMenuEvent(event: MouseEvent | KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    (!(event instanceof KeyboardEvent) ||
      (!event.isComposing &&
        event.keyCode !== 229 &&
        (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))))
  );
}

async function onDockContextMenu(event: MouseEvent | KeyboardEvent) {
  if (!isMenuEvent(event)) return;
  const target = event.target as HTMLElement | null;
  const header = target?.closest(".dv-tabs-and-actions-container");
  if (!header) return;
  const tabElement = target?.closest<HTMLElement>(".dv-tab");
  const group = dock?.groups.find((g) => g.element.contains(header));
  const tabId =
    tabElement?.querySelector<HTMLElement>("[data-tab-id]")?.dataset.tabId ??
    group?.activePanel?.id;
  if (!tabId) return;
  const anchor = tabElement ?? header.querySelector<HTMLElement>('.dv-tab[aria-selected="true"]');
  if (!anchor) return;
  tabContext.value = { tabId, afterClose: props.afterClose };
  if (!tabMenuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  tabMenu.value?.show(event instanceof MouseEvent ? event : anchor, anchor);
}

function onReady(event: DockviewReadyEvent) {
  dock = event.api;
  emit("ready", event);
}

let disposeSash: (() => void) | undefined;
onMounted(() => {
  if (root.value) disposeSash = attachDockSashBehavior(root.value);
});
onBeforeUnmount(() => {
  disposeSash?.();
});
</script>

<template>
  <div
    ref="root"
    class="editor-part"
    :inert="inert"
    @focusin="emit('focusin', $event)"
    @contextmenu.capture="onDockContextMenu"
    @keydown.capture="onDockContextMenu"
  >
    <DockviewVue
      v-show="!exclusiveTab"
      class="dockview"
      :theme="dockTheme"
      :disable-auto-resizing="disableAutoResizing"
      :disable-floating-groups="true"
      :disable-tabs-overflow-list="true"
      @ready="onReady"
      ><template #rightHeaderActions="params"
        ><TabGroupActions :params="params" /></template
      ><template #defaultTab="params"><TabHeader :params="params" /></template
      ><template #panel-extension="params"><PanelHost :params="params" /></template
    ></DockviewVue>
    <div v-if="exclusiveTab && exclusiveRenderer" class="exclusive-tab-host">
      <ScopeProvider :key="exclusiveTab.tabId" :scope="exclusiveTab.scope">
        <component :is="exclusiveRenderer.component" />
      </ScopeProvider>
    </div>
    <ContextMenu ref="tabMenu" label="Editor tab actions" :groups="tabMenuGroups" />
  </div>
</template>

<style scoped>
.editor-part,
:deep(.dockview),
.exclusive-tab-host {
  width: 100%;
  height: 100%;
}
</style>
