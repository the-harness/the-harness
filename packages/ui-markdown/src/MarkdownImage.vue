<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { sanitizeImageSrc, type ImageNodeProps } from "markstream-vue";
import { ImageLightbox } from "@harness/ui-components-base";

const props = defineProps<{ node: ImageNodeProps["node"] }>();
const image = ref<HTMLImageElement>();
const loaded = ref(false);
const failed = ref(false);
const preview = ref(false);
const src = computed(() => sanitizeImageSrc(props.node.src));
const linked = computed(() => Boolean(image.value?.closest("a")));
const description = computed(() => props.node.alt || props.node.title || "Image");

watch(src, () => {
  loaded.value = false;
  failed.value = false;
  preview.value = false;
});

function openPreview() {
  if (!loaded.value || linked.value) return;
  image.value?.focus({ preventScroll: true });
  preview.value = true;
}
</script>

<template>
  <span class="md-image">
    <img
      v-if="src && !node.loading && !failed"
      ref="image"
      :src="src"
      :alt="node.alt"
      :title="node.title || undefined"
      :role="linked ? undefined : 'button'"
      :tabindex="loaded && !linked ? 0 : -1"
      :aria-label="linked ? undefined : `Preview ${description}`"
      @load="loaded = true"
      @error="failed = true"
      @click="openPreview"
      @keydown.enter.prevent="openPreview"
      @keydown.space.prevent="openPreview"
    />
    <span
      v-if="failed || !src"
      class="md-image-error"
      role="img"
      :aria-label="`${description}: Image failed to load`"
      :data-copy-image="node.alt"
    >{{ description }} — Image failed to load</span>
    <span v-else-if="!loaded" class="md-image-loading" role="status">Loading {{ description }}…</span>
    <ImageLightbox
      v-if="preview"
      :images="[{ url: src, filename: description }]"
      :index="0"
      @close="preview = false"
    />
  </span>
</template>
