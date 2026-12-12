<script setup lang="ts">
import { Button, SelectBox } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiWorkbenchService } from "@harness/ui-workbench";

const emit = defineEmits<{ reset: []; sidebarSide: [side: "left" | "right"] }>();

const workbench = useService(UiWorkbenchService);
const sidebarLocation = workbench.sidebarLocation;
const activityBarLocation = workbench.activityBarLocation;
</script>

<template>
  <label class="setting">
    <strong>Primary sidebar</strong>
    <span>The activity bar moves with it.</span>
    <SelectBox
      :model-value="sidebarLocation"
      aria-label="Primary sidebar"
      :options="[
        { label: 'Left', value: 'left' },
        { label: 'Right', value: 'right' },
      ]"
      @update:model-value="emit('sidebarSide', $event as 'left' | 'right')"
    />
  </label>
  <label class="setting">
    <strong>Activity Bar Position</strong>
    <span>
      Place view icons beside the sidebar (Default), at its top or bottom, or hide them.
    </span>
    <SelectBox
      v-model="activityBarLocation"
      aria-label="Activity Bar Position"
      :options="[
        { label: 'Default', value: 'default' },
        { label: 'Top', value: 'top' },
        { label: 'Bottom', value: 'bottom' },
        { label: 'Hidden', value: 'hidden' },
      ]"
    />
  </label>
  <div class="setting">
    <strong>Workbench layout</strong>
    <span>Reset view placement and sizing.</span>
    <Button variant="secondary" @click="emit('reset')">Restore default layout</Button>
  </div>
</template>
