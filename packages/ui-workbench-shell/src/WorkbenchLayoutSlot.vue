<script setup lang="ts">
import { onMounted, ref } from "vue";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ params: { mount: (element: HTMLElement) => void } }>();
const element = ref<HTMLElement>();
onMounted(() => props.params.mount(element.value!));
</script>

<template>
  <div ref="element" class="workbench-layout-slot" />
</template>

<style scoped>
.workbench-layout-slot {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
</style>
