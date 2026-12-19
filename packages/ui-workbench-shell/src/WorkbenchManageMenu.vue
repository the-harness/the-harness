<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: ActivityBar, Menu. Adaptation: The same Manage actions in the activity bar or titlebar. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { ActionMenu, type ResolvedMenuGroup } from "@harness/ui-components-base";
import { RovingFocusItem } from "reka-ui";
import { useTemplateRef } from "vue";

defineProps<{
  side: "left" | "right" | "bottom";
  groups: readonly ResolvedMenuGroup[];
}>();

const menu = useTemplateRef<InstanceType<typeof ActionMenu>>("menu");
defineExpose({ focus: () => menu.value?.focus() });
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
