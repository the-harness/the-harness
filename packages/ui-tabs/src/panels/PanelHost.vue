<script setup lang="ts">
import { computed } from "vue";
import type { IDockviewPanelProps } from "dockview-vue";
import { provideScope, useService } from "@harness/ui-di";
import { UiTabsService } from "../tabs.ts";
import { DegradedTabDescriptor, PRIMARY_PANEL_ID } from "../types.ts";

const props = defineProps<{ params: IDockviewPanelProps }>();
const tabs = useService(UiTabsService);

const tabId = computed(() => (props.params.params.tabId as string | undefined) ?? props.params.api.id);
const tab = computed(() => (tabId.value ? tabs.get(tabId.value) : undefined));

if (tab.value) {
  provideScope(tab.value.scope);
}

const tabRenderer = computed(() =>
  tab.value ? tabs.getRenderer(tab.value.descriptor) : undefined,
);
const primaryView = computed(() =>
  props.params.params.panelId === PRIMARY_PANEL_ID ? tabs.primaryView.value : undefined,
);
const degradedTab = computed(() =>
  tab.value?.descriptor instanceof DegradedTabDescriptor ? tab.value.descriptor : undefined,
);
</script>
<template>
  <component :is="tabRenderer.component" v-if="tabRenderer" />
  <component :is="primaryView.component" v-else-if="primaryView" v-bind="primaryView.props" />
  <div v-else-if="degradedTab && tab" class="panel-host-degraded" role="alert">
    <span class="i-codicon-warning" aria-hidden="true" />
    <span>This tab could not be restored: {{ degradedTab.reason }}</span>
    <button type="button" @click="tabs.close(tab.tabId)">Close tab</button>
  </div>
</template>
<style scoped>
.panel-host-degraded {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  height: 100%;
  padding: 24px;
  box-sizing: border-box;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
}

.panel-host-degraded button {
  border: 1px solid var(--control-border);
  border-radius: 2px;
  padding: 4px 10px;
  color: var(--fg);
  background: var(--raised);
  font: inherit;
  cursor: pointer;
}
</style>
