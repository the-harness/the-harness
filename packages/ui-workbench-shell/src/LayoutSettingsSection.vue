<script setup lang="ts">
import { Button, SelectBox } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";

const emit = defineEmits<{ reset: [] }>();

const primarySidebar = useService(UiPrimarySidebarService);
const primarySidebarSide = primarySidebar.side;
const activityBarLocation = primarySidebar.activityBarLocation;
</script>

<template>
  <label class="setting">
    <strong>Primary sidebar</strong>
    <span>The activity bar moves with it.</span>
    <SelectBox
      v-model="primarySidebarSide"
      aria-label="Primary sidebar"
      :options="[
        { label: 'Left', value: 'left' },
        { label: 'Right', value: 'right' },
      ]"
    />
  </label>
  <label class="setting">
    <strong>Activity Bar Position</strong>
    <span>
      Place view icons beside the sidebar (Side), or at its top or bottom.
    </span>
    <SelectBox
      v-model="activityBarLocation"
      aria-label="Activity Bar Position"
      :options="[
        { label: 'Side', value: 'side' },
        { label: 'Top', value: 'top' },
        { label: 'Bottom', value: 'bottom' },
      ]"
    />
  </label>
  <div class="setting">
    <strong>Workbench layout</strong>
    <span>Reset view placement and sizing.</span>
    <Button variant="secondary" @click="emit('reset')">Restore default layout</Button>
  </div>
</template>
