<script setup lang="ts">
import { computed } from "vue";
import type { ModelId } from "@harness/model";
import type { ModelOptionValue } from "@harness/model-selection/types";
import type { SessionId } from "@harness/session-manager/types";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { useOptionalService, useService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import ModelPicker from "./ModelPicker.vue";

const props = defineProps<{ readonly sessionId?: SessionId }>();

const modelSelectionService = useService(UiModelSelectionService);
const settings = useOptionalService(UiSettingsService);

const activeModelSelection = computed(() =>
  props.sessionId ? modelSelectionService.forSession(props.sessionId) : undefined,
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
</script>

<template>
  <ModelPicker
    v-model="modelId"
    :options="options"
    :models="models"
    :session-id="sessionId"
    @update:option="updateOption"
    @manage="settings?.open('providers')"
  />
  <slot />
</template>
