<script setup lang="ts">
import { ref } from "vue";

defineProps<{
  modelValue: string;
  placeholder?: string;
  ariaLabel?: string;
  ariaInvalid?: boolean | "true" | "false";
  ariaDescribedby?: string;
  invalid?: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  input: [event: Event];
  keydown: [event: KeyboardEvent];
  compositionend: [event: CompositionEvent];
}>();

const inputEl = ref<HTMLInputElement>();

function onInput(event: Event): void {
  emit("update:modelValue", (event.target as HTMLInputElement).value);
  emit("input", event);
}

defineExpose({
  focus: () => inputEl.value?.focus(),
  select: () => inputEl.value?.select(),
});
</script>

<template>
  <div class="search-input-field" :class="{ 'is-invalid': invalid }">
    <input
      ref="inputEl"
      :value="modelValue"
      type="search"
      :aria-label="ariaLabel"
      :aria-invalid="ariaInvalid"
      :aria-describedby="ariaDescribedby"
      :placeholder="placeholder"
      class="search-input-control"
      @input="onInput"
      @keydown="emit('keydown', $event)"
      @compositionend="emit('compositionend', $event)"
    />
    <slot name="actions" />
  </div>
</template>

<style scoped>
.search-input-field {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 2px 2px 2px 6px;
  border: 1px solid var(--vscode-input-border, var(--control-border));
  border-radius: 2px;
  background: var(--vscode-input-background, var(--input));
  color: var(--vscode-input-foreground, var(--fg));
}

.search-input-field:focus-within {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}

.search-input-field.is-invalid {
  border-color: var(--vscode-inputValidation-errorBorder, #be1100);
}

.search-input-field.is-invalid:focus-within {
  outline-color: var(--vscode-inputValidation-errorBorder, #be1100);
}

.search-input-field :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  border-radius: 2px;
}

.search-input-control {
  flex: 1;
  min-width: 0;
  height: 20px;
  line-height: 20px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font-size: 13px;
}

.search-input-control::placeholder {
  color: var(--vscode-input-placeholderForeground, var(--subtle));
}

.search-input-control:focus-visible {
  outline: none;
}

.search-input-control::-webkit-search-cancel-button {
  appearance: none;
}
</style>
