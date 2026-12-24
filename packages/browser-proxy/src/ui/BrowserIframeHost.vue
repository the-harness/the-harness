<script setup lang="ts">
import { useOptionalService } from "@harness/ui-di";
import { computed, onBeforeUnmount, onMounted, reactive, watch } from "vue";
import { UiBrowserService, type BrowserSessionController } from "./session.ts";

const uiBrowser = useOptionalService(UiBrowserService);

const hostedSessions = computed(() => {
  if (!uiBrowser) return [];
  return uiBrowser.sessions.value.filter(
    (s): s is BrowserSessionController => uiBrowser.hostedIds.has(s.id) && "attachIframe" in s,
  );
});

const rects = reactive(
  new Map<string, { left: number; top: number; width: number; height: number }>(),
);
const iframeRefs = new Map<string, HTMLIFrameElement>();
const lastSize = new Map<string, { width: number; height: number }>();
let rafId: number | null = null;
let resizeObserver: ResizeObserver | null = null;
let layoutObserver: MutationObserver | null = null;

function syncRects(): void {
  if (!uiBrowser) return;
  for (const session of hostedSessions.value) {
    const slot = uiBrowser.viewports.get(session.id);
    if (!slot || !session.url.value) {
      rects.delete(session.id);
      continue;
    }
    const r = slot.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || !slot.checkVisibility({ visibilityProperty: true })) {
      rects.delete(session.id);
      continue;
    }
    const prev = rects.get(session.id);
    if (
      !prev ||
      prev.left !== r.left ||
      prev.top !== r.top ||
      prev.width !== r.width ||
      prev.height !== r.height
    ) {
      lastSize.set(session.id, { width: r.width, height: r.height });
      rects.set(session.id, {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      });
    }
  }
}

function scheduleSync(): void {
  if (typeof window === "undefined" || rafId !== null) return;
  rafId = window.requestAnimationFrame(() => {
    rafId = null;
    syncRects();
  });
}

function bindIframe(session: BrowserSessionController, el: unknown): void {
  const iframe = el instanceof HTMLIFrameElement ? el : null;
  const prev = iframeRefs.get(session.id) ?? null;
  if (prev === iframe) return;
  if (iframe) {
    iframeRefs.set(session.id, iframe);
    session.attachIframe(iframe);
  } else {
    lastSize.delete(session.id);
    rects.delete(session.id);
    iframeRefs.delete(session.id);
    session.attachIframe(null);
  }
}

function frameStyle(sessionId: string) {
  const rect = rects.get(sessionId);
  if (!rect) {
    // Keep responsive layouts and agent screenshots stable while a tab is in the background.
    const size = lastSize.get(sessionId);
    return {
      position: "fixed" as const,
      left: "-9999px",
      top: "-9999px",
      width: `${size?.width ?? 1024}px`,
      height: `${size?.height ?? 768}px`,
      visibility: "hidden" as const,
      pointerEvents: "none" as const,
      border: "none",
    };
  }
  return {
    position: "fixed" as const,
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    zIndex: 5,
    visibility: "visible" as const,
    pointerEvents: "auto" as const,
    border: "none",
    background: "#ffffff",
  };
}

function observeViewports(): void {
  resizeObserver?.disconnect();
  layoutObserver?.disconnect();
  for (const slot of uiBrowser?.viewports.values() ?? []) {
    resizeObserver?.observe(slot);
    // Dockview switches keep-mounted panels via ancestor visibility without resizing.
    for (let el = slot.parentElement; el; el = el.parentElement) {
      layoutObserver?.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
    }
  }
  syncRects();
  scheduleSync();
}

watch(() => [...(uiBrowser?.viewports.entries() ?? [])], observeViewports, { flush: "post" });
watch(() => hostedSessions.value.map((s) => s.url.value), scheduleSync, { flush: "post" });

onMounted(() => {
  resizeObserver = new ResizeObserver(scheduleSync);
  layoutObserver = new MutationObserver(scheduleSync);
  observeViewports();
  window.addEventListener("resize", scheduleSync);
  window.addEventListener("scroll", scheduleSync, true);
});

onBeforeUnmount(() => {
  if (rafId !== null) window.cancelAnimationFrame(rafId);
  resizeObserver?.disconnect();
  layoutObserver?.disconnect();
  window.removeEventListener("resize", scheduleSync);
  window.removeEventListener("scroll", scheduleSync, true);
});
</script>

<template>
  <div class="harness-browser-iframe-host">
    <iframe
      v-for="session in hostedSessions"
      :key="session.id"
      :ref="(el) => bindIframe(session, el)"
      :style="frameStyle(session.id)"
      :title="session.title.value || 'Browser page'"
      :inert="!rects.has(session.id)"
      referrerpolicy="origin"
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock"
      allow="clipboard-write; fullscreen; cross-origin-isolated"
    />
  </div>
</template>

<style scoped>
.harness-browser-iframe-host {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 5;
}
</style>
