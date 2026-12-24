<script setup lang="ts">
import type { ConfiguredProviderInfo } from "@harness/provider-manager/ui";

const props = defineProps<{
  readonly type: string;
  readonly config: Record<string, unknown>;
  readonly provider?: ConfiguredProviderInfo;
}>();
const emit = defineEmits<{
  "update:config": [config: Record<string, unknown>];
}>();

function updateField(key: string, value: unknown) {
  emit("update:config", {
    ...props.config,
    protocol: props.type,
    [key]: value,
  });
}
</script>

<template>
  <label>
    <span>Catalog URL</span>
    <input
      :value="typeof config.catalogUrl === 'string' ? config.catalogUrl : ''"
      type="url"
      placeholder="https://.../models"
      autocomplete="off"
      spellcheck="false"
      @input="updateField('catalogUrl', ($event.target as HTMLInputElement).value.trim() || undefined)"
    />
  </label>
  <label class="catalog-mode">
    <input
      :checked="config.autoDiscover !== false"
      type="checkbox"
      @change="updateField('autoDiscover', ($event.target as HTMLInputElement).checked)"
    />
    <span>Auto-load model catalog</span>
  </label>
</template>
