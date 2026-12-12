<script setup lang="ts">
import { computed } from "vue";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { brand } from "@harness/brand";
import type { ModelId } from "@harness/model";
import type { ModelOptionValue } from "@harness/model-selection/types";
import type { SessionId } from "@harness/session-manager/types";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import ModelPicker from "./ModelPicker.vue";

const props = defineProps<{ readonly sessionId?: string }>();

const modelSelectionService = useService(UiModelSelectionService);
const agentPresetService = useOptionalService(UiAgentPresetService);
const settings = useOptionalService(UiSettingsService);

const activeModelSelection = computed(() =>
  props.sessionId ? modelSelectionService.forSession(brand<SessionId>(props.sessionId)) : undefined,
);
const modelId = computed({
  get: () => activeModelSelection.value?.model.value ?? modelSelectionService.model.value,
  set: (value: ModelId | "") => {
    if (activeModelSelection.value) activeModelSelection.value.model.value = value;
    else modelSelectionService.model.value = value;
  },
});
const models = computed(
  () => activeModelSelection.value?.models.value ?? modelSelectionService.models.value,
);
const options = computed(() => activeModelSelection.value?.options.value);
function updateOption(key: string, value: ModelOptionValue | undefined): void {
  const sel = activeModelSelection.value;
  if (!sel) return;
  const next = { ...sel.options.value };
  if (value === undefined) delete next[key];
  else next[key] = value;
  sel.options.value = next;
}

const activeAgentPreset = computed(() =>
  props.sessionId ? agentPresetService?.forSession(props.sessionId) : undefined,
);
const selectedPreset = computed(
  () => activeAgentPreset.value?.selectedPreset.value ?? agentPresetService?.selectedPreset.value,
);
const isAgentManaged = computed(
  () => Boolean(selectedPreset.value?.modelManaged) && models.value.length === 0,
);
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
    :options="options"
    :models="models"
    :session-id="sessionId"
    @update:option="updateOption"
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
