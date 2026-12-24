<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: IconButton, ActionBar. Adaptation: native labeled action with UnoCSS Codicons. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
withDefaults(
  defineProps<{
    icon: string;
    label: string;
    active?: boolean;
    buttonRef?(button: HTMLButtonElement | null): void;
  }>(),
  { active: undefined },
);
</script>
<template>
  <button :ref="buttonRef" class="icon-button" :class="{ active }" :aria-label="label" :aria-pressed="active" :title="label" type="button">
    <span :class="icon" aria-hidden="true" />
  </button>
</template>
