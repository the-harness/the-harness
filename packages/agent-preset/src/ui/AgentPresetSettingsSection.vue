<script setup lang="ts">
import { computed } from "vue";
import { SelectBox } from "@harness/ui-components-base";
import { useOptionalService } from "@harness/ui-di";
import { UiAgentPresetService } from "./index.ts";

const agentPresets = useOptionalService(UiAgentPresetService);
const options = computed(() =>
  (agentPresets?.presets.value ?? []).map((preset) => ({
    label: preset.name,
    value: preset.id,
  })),
);
const defaultPreset = computed({
  get: () => agentPresets?.defaultPreset.value ?? "",
  set: (value: string) => {
    if (agentPresets) agentPresets.defaultPreset.value = value;
  },
});
</script>

<template>
  <label v-if="agentPresets" class="setting">
    <strong>Default coding agent</strong>
    <span>Used for new conversations unless overridden by workspace settings.</span>
    <SelectBox
      v-model="defaultPreset"
      aria-label="Default coding agent"
      :options="options"
    />
  </label>
</template>
