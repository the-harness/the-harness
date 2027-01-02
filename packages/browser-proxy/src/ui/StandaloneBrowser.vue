<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import InAppBrowser from "./InAppBrowser.vue";

const props = defineProps<{
  readonly sessionId?: string;
  readonly initialUrl?: string;
}>();

const browserRef = ref<InstanceType<typeof InAppBrowser> | null>(null);

watch(
  () => [
    browserRef.value?.session.title.value,
    browserRef.value?.session.url.value,
  ] as const,
  ([title, url]) => {
    if (typeof document === "undefined") return;
    document.title = title ? `${title} — Harness Browser` : url ? `${url} — Harness Browser` : "Harness Browser";
  },
  { immediate: true },
);

function onBeforeUnload(event: BeforeUnloadEvent): void {
  const session = browserRef.value?.session;
  if (!session) return;
  if (session.agentGrant.value || session.url.value || props.sessionId) {
    event.preventDefault();
    event.returnValue = "";
  }
}

onMounted(() => {
  if (props.sessionId) {
    browserRef.value?.session.allowAgentControl();
  }
  window.addEventListener("beforeunload", onBeforeUnload);
});

onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", onBeforeUnload);
});
</script>

<template>
  <div class="harness-standalone-browser">
    <InAppBrowser
      ref="browserRef"
      :session-id="sessionId"
      :initial-url="initialUrl"
      :standalone="true"
    />
  </div>
</template>

<style scoped>
.harness-standalone-browser {
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--h-bg, #ffffff);
}
</style>
