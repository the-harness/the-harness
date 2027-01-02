<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; component: Checkbox. Adaptation: native switch with label and disabled feedback. -->
<script setup lang="ts">
import type { StyleValue } from "vue";

defineOptions({ inheritAttrs: false });
defineProps<{
  label?: string;
  ariaLabel?: string;
  disabled?: boolean;
}>();

const model = defineModel<boolean>({ required: true });
</script>

<template>
  <label
    class="switch-control inline-flex items-center gap-2 cursor-pointer select-none"
    :class="[$attrs.class, { 'is-disabled': disabled }]"
    :style="$attrs.style as StyleValue"
  >
    <input
      v-bind="{ ...$attrs, class: undefined, style: undefined }"
      v-model="model"
      class="shrink-0"
      type="checkbox"
      role="switch"
      :aria-checked="model"
      :aria-label="ariaLabel ?? label"
      :disabled="disabled"
    />
    <span v-if="label">{{ label }}</span>
  </label>
</template>

<style scoped>
.switch-control.is-disabled {
  cursor: default;
  opacity: 0.4;
}
</style>
