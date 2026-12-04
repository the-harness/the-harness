<script setup lang="ts">
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { Button, SelectBox } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";

const settings = useService(UiSettingsService);
const modelSelection = useService(UiModelSelectionService);
const modelId = modelSelection.model;
</script>

<template>
  <label class="setting">
    <strong>Default model</strong>
    <span>Used for new requests.</span>
    <SelectBox
      v-model="modelId"
      aria-label="Default model"
      :options="modelSelection.models.value.map((item) => ({ label: item.name, value: item.id }))"
    />
  </label>
  <div class="setting">
    <strong>Model Providers</strong>
    <Button @click="settings.open('providers')">Manage Model Providers</Button>
  </div>
</template>
