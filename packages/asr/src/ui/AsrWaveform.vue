<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{
  readonly amplitude: () => number;
  readonly label?: string;
}>();

const BAR_COUNT = 32;
const svgEl = ref<SVGSVGElement>();
let frameId: number | undefined;

onMounted(() => {
  const svg = svgEl.value;
  if (!svg) return;
  const bars = Array.from(svg.querySelectorAll("line"))
    .reverse()
    .map((element) => ({ element, level: 0 }));
  let previous = -Infinity;

  const draw = (now: number) => {
    if (now - previous >= 50) {
      previous = now;
      let next = props.amplitude();
      for (const bar of bars) {
        const prev = bar.level;
        bar.level = next;
        next = prev;
        const height = 1.5 + Math.min(1, bar.level * 5) * 14;
        bar.element.setAttribute("y1", String(16 - height));
        bar.element.setAttribute("y2", String(16 + height));
      }
    }
    frameId = requestAnimationFrame(draw);
  };
  frameId = requestAnimationFrame(draw);
});

onBeforeUnmount(() => {
  if (frameId !== undefined) cancelAnimationFrame(frameId);
});
</script>

<template>
  <svg
    ref="svgEl"
    class="asr-waveform"
    viewBox="0 0 256 32"
    preserveAspectRatio="none"
    role="img"
    :aria-label="label ?? 'Recording waveform'"
  >
    <line
      v-for="index in BAR_COUNT"
      :key="index"
      :x1="(index - 1) * 8 + 4"
      :x2="(index - 1) * 8 + 4"
      y1="14.5"
      y2="17.5"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      :opacity="0.3 + index / (BAR_COUNT * 1.4)"
    />
  </svg>
</template>

<style scoped>
.asr-waveform {
  display: block;
  width: 96px;
  height: 18px;
  color: var(--vscode-descriptionForeground, currentColor);
}
</style>
