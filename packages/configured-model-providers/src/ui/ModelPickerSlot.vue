<script setup lang="ts">
import { computed } from "vue";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import ModelPicker from "./ModelPicker.vue";

const props = defineProps<{ readonly sessionId?: string }>();

const modelSelectionService = useService(UiModelSelectionService);
const agentPresetService = useOptionalService(UiAgentPresetService);
const settings = useOptionalService(UiSettingsService);

const activeModelSelection = computed(() =>
  props.sessionId ? modelSelectionService.forSession(props.sessionId) : undefined,
);
const modelId = computed({
  get: () => activeModelSelection.value?.model.value ?? modelSelectionService.model.value,
  set: (value: string) => {
    if (activeModelSelection.value) activeModelSelection.value.model.value = value;
    else modelSelectionService.model.value = value;
  },
});
const models = computed(
  () => activeModelSelection.value?.models.value ?? modelSelectionService.models.value,
);
const reasoning = computed({
  get: () => activeModelSelection.value?.reasoning.value,
  set: (value: boolean | string | undefined) => {
    if (activeModelSelection.value) activeModelSelection.value.reasoning.value = value;
  },
});

const activeAgentPreset = computed(() =>
  props.sessionId ? agentPresetService?.forSession(props.sessionId) : undefined,
);
const selectedPreset = computed(
  () => activeAgentPreset.value?.selectedPreset.value ?? agentPresetService?.selectedPreset.value,
);
const isAgentManaged = computed(
  () => Boolean(selectedPreset.value?.modelManaged) && models.value.length === 0,
);

function refreshModels(): void {
  void (activeModelSelection.value?.refreshModels() ?? modelSelectionService.refreshModels());
}
</script>

<template>
  <span
    v-if="isAgentManaged"
    class="composer-agent-managed"
    title="Model is managed by the selected ACP agent"
  >
    Agent-managed
  </span>
  <ModelPicker
    v-else
    v-model="modelId"
    v-model:reasoning="reasoning"
    :models="models"
    :session-id="sessionId"
    @open="refreshModels"
    @manage="settings?.open('providers')"
  />
  <slot />
</template>

<style scoped>
.composer-agent-managed {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 7px;
  border-radius: 3px;
  color: var(--muted);
  font-size: 11px;
  user-select: none;
  white-space: nowrap;
}
</style>
