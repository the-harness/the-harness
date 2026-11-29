<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Menu, Dropdown, Radio. Adaptation: session model list and capability-driven thinking segments in a Reka popover. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  ListboxContent,
  ListboxItem,
  ListboxRoot,
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
  RadioGroupItem,
  RadioGroupRoot,
} from "reka-ui";
import type { ChatModel, ChatReasoning } from "../types.ts";

const props = defineProps<{
  models: readonly ChatModel[];
  modelValue: string;
  reasoning?: ChatReasoning;
  sessionId?: string;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: string];
  "update:reasoning": [value: ChatReasoning | undefined];
  open: [];
}>();
const open = ref(false);
const model = computed(() => props.models.find((item) => item.id === props.modelValue));
const hasThinking = computed(() => model.value?.reasoning === true
  || (Array.isArray(model.value?.reasoning) && model.value.reasoning.length > 0));
const multipleProviders = computed(() => new Set(props.models.map((item) => item.provider)).size > 1);
const levels = computed(() => {
  const capability = model.value?.reasoning;
  const values: ChatReasoning[] = capability === true ? [false, true]
    : Array.isArray(capability) ? capability : [];
  return values.map((value) => ({ id: String(value), label: labelFor(value), value }));
});
const selectedLevel = computed(() => levels.value.find(
  (item) => item.value === (props.reasoning ?? model.value?.defaultReasoning),
));

function labelFor(value: ChatReasoning): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (value === "xhigh") return "Extra high";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function selectModel(id: string) {
  emit("update:modelValue", id);
  open.value = false;
}

function selectReasoning(id: unknown) {
  if (typeof id !== "string") return;
  emit("update:reasoning", levels.value.find((item) => item.id === id)?.value);
}

let ownerChanged = false;
watch(() => props.sessionId, () => {
  ownerChanged = open.value;
  open.value = false;
});
watch(open, (value) => {
  if (value) {
    ownerChanged = false;
    emit("open");
  }
});
function closeAutoFocus(event: Event) {
  if (ownerChanged) event.preventDefault();
  ownerChanged = false;
}
</script>

<template>
  <PopoverRoot v-model:open="open" :modal="false">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="menu-trigger model-picker-trigger"
        aria-label="Select model"
        :title="selectedLevel ? `${model?.name} · Thinking: ${selectedLevel.label}` : model?.name ?? 'Select model'"
        @keydown.down.prevent="open = true"
        @keydown.up.prevent="open = true"
      >
        <span class="model-picker-name">{{ model?.name ?? "No model" }}</span>
        <span v-if="selectedLevel" class="model-picker-effort">
          <span class="model-picker-dot" aria-hidden="true">·</span>
          {{ selectedLevel.label }}
        </span>
        <span class="i-codicon-chevron-down model-picker-chevron" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        class="popup-menu model-picker-popup"
        side="top"
        align="start"
        :side-offset="5"
        :collision-padding="8"
        @close-auto-focus="closeAutoFocus"
      >
        <ListboxRoot :model-value="modelValue" selection-behavior="replace" highlight-on-hover>
          <ListboxContent class="model-picker-list" aria-label="Models">
            <ListboxItem
              v-for="item in models"
              :key="item.id"
              :value="item.id"
              as="button"
              type="button"
              class="model-picker-item"
              :aria-label="item.name"
              @select="selectModel(item.id)"
            >
              <span class="model-picker-copy">
                <span class="model-picker-item-name">{{ item.name }}</span>
                <span v-if="multipleProviders" class="model-picker-provider">{{ item.provider }}</span>
              </span>
              <span class="model-picker-check" aria-hidden="true">
                <span v-if="item.id === modelValue" class="i-codicon-check" />
              </span>
            </ListboxItem>
          </ListboxContent>
        </ListboxRoot>
        <p v-if="models.length === 0" class="model-picker-empty">No models available</p>
        <div v-if="hasThinking" class="model-picker-thinking">
          <RadioGroupRoot
            :model-value="selectedLevel?.id"
            class="model-picker-levels"
            aria-label="Thinking level"
            orientation="horizontal"
            @update:model-value="selectReasoning"
          >
            <RadioGroupItem v-for="item in levels" :key="item.id" :value="item.id" class="model-picker-level">
              {{ item.label }}
            </RadioGroupItem>
          </RadioGroupRoot>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>

<style scoped>
.model-picker-trigger {
  min-width: 0;
}
.model-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.model-picker-effort {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  flex-shrink: 0;
  color: var(--muted);
}
.model-picker-dot {
  opacity: 0.55;
}
.model-picker-chevron {
  flex-shrink: 0;
  color: var(--muted);
}
:global(.popup-menu.model-picker-popup) {
  width: min(248px, calc(100vw - 16px));
  max-height: min(60vh, var(--reka-popover-content-available-height));
  padding: 4px;
}
.model-picker-list {
  max-height: 240px;
  overflow-y: auto;
  outline: none;
}
.model-picker-item {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 12px;
  min-height: 30px;
  padding: 5px 8px;
  border-radius: 3px;
  text-align: left;
  line-height: 18px;
  cursor: pointer;
  outline: none;
}
.model-picker-item:hover,
.model-picker-item[data-highlighted] {
  background: var(--menu-selection);
  color: var(--strong);
}
.model-picker-item:focus-visible,
.model-picker-level:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
.model-picker-copy {
  flex: 1;
  min-width: 0;
}
.model-picker-item-name {
  overflow-wrap: anywhere;
}
.model-picker-provider {
  display: block;
  color: var(--muted);
  font-size: 11px;
}
.model-picker-check {
  display: inline-flex;
  width: 16px;
  flex-shrink: 0;
}
.model-picker-thinking {
  margin-top: 4px;
  padding: 4px 8px 5px;
}
.model-picker-levels {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 4px;
}
.model-picker-level {
  flex: 1 0 auto;
  min-height: 24px;
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 3px;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.model-picker-level:hover {
  color: var(--fg);
  background: var(--hover);
}
.model-picker-level[data-state="checked"] {
  color: var(--fg);
  background: color-mix(in srgb, var(--fg) 10%, transparent);
  border-color: var(--vscode-contrastActiveBorder, transparent);
}
.model-picker-empty {
  margin: 7px 0 0;
  color: var(--muted);
  font-size: 11px;
  line-height: 16px;
}
.model-picker-empty {
  padding: 4px 8px 8px;
}
@media (prefers-reduced-motion: reduce) {
  :global(.popup-menu.model-picker-popup[data-state="open"]) {
    animation: none;
  }
}
</style>
