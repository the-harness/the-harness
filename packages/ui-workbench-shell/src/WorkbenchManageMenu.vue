<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: ActivityBar, Menu. Adaptation: The same Manage actions in the activity bar or titlebar. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { ActionMenu } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { RovingFocusItem } from "reka-ui";
import { computed, useTemplateRef } from "vue";

const props = defineProps<{
  side: "left" | "right" | "bottom";
}>();
const emit = defineEmits<{ settings: []; commands: [] }>();

const menu = useTemplateRef<InstanceType<typeof ActionMenu>>("menu");
defineExpose({ focus: () => menu.value?.focus() });

const workbench = useService(UiWorkbenchService);
const groups = computed(() =>
  workbench.manageMenu.resolve({
    openSettings: () => emit("settings"),
    openCommands: () => emit("commands"),
  }),
);
</script>

<template>
  <RovingFocusItem as-child>
    <ActionMenu
      ref="menu"
      class="manage-button"
      label="Manage"
      :groups="groups"
      :side="side"
    >
      <span class="i-codicon-settings-gear" aria-hidden="true" />
    </ActionMenu>
  </RovingFocusItem>
</template>
