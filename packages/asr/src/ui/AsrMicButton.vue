<!-- @unocss-include -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { UiComposerService } from "@harness/chat-composer/ui";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import AsrWaveform from "./AsrWaveform.vue";
import { UiAsrService } from "./index.ts";

const props = defineProps<{ sessionId?: SessionId }>();

const composer = useService(UiComposerService);
const asr = useOptionalService(UiAsrService);

const isAvailable = computed(() => asr?.available.value ?? false);
const status = computed(() => asr?.state.value.status ?? "idle");
const isExpanded = computed(() => status.value !== "idle");
const isRecording = computed(() => status.value === "recording");
const isFinishing = computed(() => status.value === "finishing");

const statusText = computed(() => {
  if (status.value === "starting") return "Starting mic…";
  if (status.value === "finishing") return "Finalizing…";
  return "";
});

function amplitude(): number {
  return asr?.amplitude() ?? 0;
}

function onStartClick() {
  if (!asr || !isAvailable.value) return;
  void asr.start(composer);
}

function onStopClick() {
  if (!asr || isFinishing.value) return;
  void asr.stop();
}

function onCancelClick() {
  if (!asr || isFinishing.value) return;
  void asr.cancel();
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && isExpanded.value && !isFinishing.value) {
    event.preventDefault();
    void asr?.cancel();
  }
}

function onVisibilityChange() {
  if (document.hidden && isRecording.value) {
    void asr?.cancel();
  }
}

watch(
  () => props.sessionId,
  () => {
    if (isExpanded.value) {
      void asr?.cancel();
    }
  },
);

onMounted(() => {
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("visibilitychange", onVisibilityChange);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKeydown);
  document.removeEventListener("visibilitychange", onVisibilityChange);
});
</script>

<template>
  <template v-if="isAvailable">
    <IconButton
      v-if="!isExpanded"
      icon="i-codicon-mic"
      label="Voice input"
      @mousedown.prevent
      @click="onStartClick"
    />
    <div v-else class="asr-capture-pill" :data-asr-phase="status">
      <IconButton
        icon="i-codicon-close"
        label="Cancel voice input (Esc)"
        :disabled="isFinishing"
        @mousedown.prevent
        @click="onCancelClick"
      />
      <AsrWaveform v-if="isRecording" :amplitude="amplitude" label="Recording audio" />
      <span v-else class="asr-status-text" role="status">{{ statusText }}</span>
      <IconButton
        v-if="isRecording"
        icon="i-codicon-debug-stop text-[var(--vscode-errorForeground)]"
        label="Stop voice input"
        @mousedown.prevent
        @click="onStopClick"
      />
    </div>
  </template>
</template>

<style scoped>
.asr-capture-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.14));
}

.asr-status-text {
  font-size: 11px;
  color: var(--vscode-descriptionForeground, inherit);
  padding: 0 6px;
  white-space: nowrap;
}
</style>
