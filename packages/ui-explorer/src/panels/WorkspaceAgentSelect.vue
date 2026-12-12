<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: SelectBox, IconLabel
  Adaptation: Workspace agent selection with the composer picker's icons and descriptions, plus an explicit global-default option.
-->
<script setup lang="ts">
import { computed } from "vue";
import type { ChatPreset } from "@harness/agent-preset/types";
import { PresetIcon } from "@harness/ui-components-base";
import {
  SelectContent, SelectIcon, SelectItem, SelectItemIndicator, SelectItemText,
  SelectPortal, SelectRoot, SelectTrigger, SelectValue, SelectViewport,
} from "reka-ui";

const props = defineProps<{ presets: readonly ChatPreset[]; loading: boolean }>();
const emit = defineEmits<{ open: [] }>();
const model = defineModel<string>({ required: true });
const selected = computed(() => props.presets.find((preset) => preset.id === model.value));
const value = computed({
  get: () => `:${model.value}`,
  set: (value: string) => { model.value = value.slice(1); },
});
const label = computed(() => !model.value ? "Use Global Default"
  : selected.value?.name ?? (props.loading ? "Loading coding agent…" : `Unavailable agent (${model.value})`));
</script>

<template>
  <SelectRoot v-model="value" @update:open="(open) => { if (open) emit('open'); }">
    <SelectTrigger class="workspace-agent-select" aria-label="Default coding agent" :aria-busy="loading"
      @click.capture.prevent>
      <SelectValue class="workspace-agent-value">
        <PresetIcon v-if="model" :icon="selected?.icon" />
        <span v-else class="i-codicon-globe" aria-hidden="true" />
        <span class="workspace-agent-name">{{ label }}</span>
      </SelectValue>
      <SelectIcon as-child><span class="i-codicon-chevron-down" aria-hidden="true" /></SelectIcon>
    </SelectTrigger>
    <SelectPortal>
      <SelectContent class="workspace-agent-popup" position="popper" align="start"
        aria-label="Default coding agent" :side-offset="2" :collision-padding="8"
        :disable-outside-pointer-events="false" :body-lock="false">
        <SelectViewport class="workspace-agent-options">
          <SelectItem value=":" text-value="Use Global Default" class="workspace-agent-option">
            <span class="workspace-agent-icon i-codicon-globe" aria-hidden="true" />
            <span class="workspace-agent-copy">
              <SelectItemText>Use Global Default</SelectItemText>
              <span class="workspace-agent-description">Follow the global coding agent selection.</span>
            </span>
            <span class="workspace-agent-check" aria-hidden="true">
              <SelectItemIndicator class="i-codicon-check" />
            </span>
          </SelectItem>
          <SelectItem v-for="preset in presets" :key="preset.id" :value="`:${preset.id}`"
            :text-value="preset.name" :aria-label="preset.name" :aria-description="preset.description"
            class="workspace-agent-option">
            <span class="workspace-agent-icon"><PresetIcon :icon="preset.icon" /></span>
            <span class="workspace-agent-copy">
              <SelectItemText>{{ preset.name }}</SelectItemText>
              <span v-if="preset.description" class="workspace-agent-description">{{ preset.description }}</span>
            </span>
            <span class="workspace-agent-check" aria-hidden="true">
              <SelectItemIndicator class="i-codicon-check" />
            </span>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>

<style scoped>
.workspace-agent-select {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 320px;
  max-width: 100%;
  min-height: 26px;
  padding: 3px 7px;
  border: 1px solid var(--control-border);
  border-radius: 3px;
  background: var(--input);
  color: var(--fg);
  text-align: start;
}
.workspace-agent-select[data-state="open"] {
  border-color: var(--selection-border);
}
.workspace-agent-value {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.workspace-agent-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:global(.workspace-agent-popup) {
  z-index: 1600;
  width: 320px;
  max-width: min(420px, var(--reka-select-content-available-width));
  max-height: min(60vh, var(--reka-select-content-available-height));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--raised);
  color: var(--fg);
  box-shadow: 0 4px 16px var(--shadow);
}
:global(.workspace-agent-options) { padding: 3px; min-height: 0; }
.workspace-agent-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px;
  border-radius: 3px;
  outline: none;
  cursor: pointer;
}
.workspace-agent-option[data-highlighted] {
  background: var(--menu-selection);
  color: var(--strong);
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
.workspace-agent-icon, .workspace-agent-check {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 16px;
  height: 18px;
}
.workspace-agent-copy { flex: 1; min-width: 0; line-height: 18px; overflow-wrap: anywhere; }
.workspace-agent-description { display: block; margin-top: 2px; font-size: 11px; line-height: 16px; color: var(--muted); }
.workspace-agent-option[data-highlighted] .workspace-agent-description { color: inherit; }
</style>
