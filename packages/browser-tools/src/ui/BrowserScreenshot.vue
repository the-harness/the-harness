<script setup lang="ts">
import { useImageSrc } from "@harness/chat-transcript/ui";
import type { ImageBlock } from "@harness/llm";
import { ImageLightbox } from "@harness/ui-components-base";
import { computed, reactive } from "vue";

const props = defineProps<{ image: ImageBlock; host?: string }>();
const emit = defineEmits<{ close: [] }>();
const unavailable = reactive(new Set<string>());
const imageSrc = useImageSrc(unavailable);
const item = computed(() => ({
  url: imageSrc(props.image) ?? "",
  filename: props.host ? `Screenshot · ${props.host}` : "Browser screenshot",
  unavailable: Boolean(props.image.fileId && unavailable.has(props.image.fileId)),
}));
</script>

<template>
  <ImageLightbox :images="[item]" :index="0" @close="emit('close')" />
</template>
