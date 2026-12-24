<script setup lang="ts">
import { useOptionalService } from "@harness/ui-di";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { UiCdpBrowserService, type BrowserCdpInputEvent } from "./index.ts";

const props = defineProps<{
  readonly sessionId: string;
  readonly initialUrl?: string;
}>();

const uiCdp = useOptionalService(UiCdpBrowserService);
const tab = computed(() => uiCdp?.tabs.value.find((t) => t.id === props.sessionId) ?? null);

const urlInput = ref(
  props.initialUrl && props.initialUrl !== "about:blank" ? props.initialUrl : "",
);
const viewportRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const frameWidth = ref(1280);
const frameHeight = ref(800);
const hasFrame = ref(false);
const navError = ref("");
const localLoading = ref(false);
const composing = ref(false);
const isLoading = computed(() => localLoading.value || Boolean(tab.value?.loading));

const showStartPage = computed(() => !tab.value?.url || tab.value.url === "about:blank");

const quickLinks = [
  { title: "MDN Web Docs", url: "https://developer.mozilla.org" },
  { title: "GitHub", url: "https://github.com" },
  { title: "Wikipedia", url: "https://en.wikipedia.org" },
];

watch(
  () => tab.value?.url,
  (nextUrl) => {
    if (nextUrl && nextUrl !== "about:blank") {
      urlInput.value = nextUrl;
    } else if (nextUrl === "about:blank") {
      urlInput.value = "";
    }
  },
  { immediate: true },
);

let streamAbort: AbortController | null = null;
let resizeObserver: ResizeObserver | null = null;
let resizeTimer: ReturnType<typeof setTimeout> | null = null;

function drawBase64Frame(
  data: string,
  width: number,
  height: number,
  mimeType: "image/png" | "image/jpeg" = "image/png",
): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const img = new Image();
  img.onload = () => {
    frameWidth.value = width || img.naturalWidth || 1280;
    frameHeight.value = height || img.naturalHeight || 800;
    const pixelWidth = img.naturalWidth || frameWidth.value;
    const pixelHeight = img.naturalHeight || frameHeight.value;
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      hasFrame.value = true;
    }
  };
  img.src = `data:${mimeType};base64,${data}`;
}

async function pumpFrames(sessionId: string): Promise<void> {
  if (!uiCdp) return;
  streamAbort?.abort();
  const ac = new AbortController();
  streamAbort = ac;
  while (!ac.signal.aborted) {
    try {
      for await (const frame of uiCdp.subscribeFrames(sessionId, ac.signal)) {
        if (ac.signal.aborted) break;
        drawBase64Frame(frame.data, frame.width, frame.height, frame.mimeType ?? "image/jpeg");
      }
    } catch {
      // Retry stream connection if the tab is still mounted.
    }
    if (ac.signal.aborted) break;
    await new Promise((r) => setTimeout(r, 800));
  }
}

function getViewportMetrics(): {
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
} | undefined {
  const el = viewportRef.value;
  if (!el) return undefined;
  const rect = el.getBoundingClientRect();
  if (rect.width < 100 || rect.height < 100) return undefined;
  const dpr = typeof window !== "undefined" ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 1;
  return {
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    deviceScaleFactor: dpr,
  };
}

async function syncViewportSize(): Promise<void> {
  const metrics = getViewportMetrics();
  if (!metrics) return;
  await sendInput({
    type: "resize",
    ...metrics,
  });
}

let mountReady = false;

watch(
  () => props.sessionId,
  (id) => {
    hasFrame.value = false;
    if (!mountReady) return;
    requestAnimationFrame(() => {
      void syncViewportSize().then(() => pumpFrames(id));
    });
  },
);

onMounted(() => {
  mountReady = true;
  requestAnimationFrame(() => {
    void syncViewportSize().then(() => pumpFrames(props.sessionId));
  });
  const el = viewportRef.value;
  if (el && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 100 || rect.height < 100) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const dpr =
          typeof window !== "undefined" ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 1;
        void sendInput({
          type: "resize",
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          deviceScaleFactor: dpr,
        });
      }, 100);
    });
    resizeObserver.observe(el);
  }
});

let pendingMove: { x: number; y: number; buttons: number } | null = null;
let moveRaf = 0;

onBeforeUnmount(() => {
  streamAbort?.abort();
  streamAbort = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (resizeTimer) clearTimeout(resizeTimer);
  if (moveRaf) cancelAnimationFrame(moveRaf);
});

function sendInput(event: BrowserCdpInputEvent): Promise<void> {
  if (!uiCdp) return Promise.resolve();
  return uiCdp.sendInput(props.sessionId, event).catch(() => {});
}

function mapCoords(e: MouseEvent | WheelEvent): { x: number; y: number } {
  const canvas = canvasRef.value;
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: Math.round(((e.clientX - rect.left) / rect.width) * frameWidth.value),
    y: Math.round(((e.clientY - rect.top) / rect.height) * frameHeight.value),
  };
}

function mapMouseButton(button: number): "left" | "middle" | "right" {
  if (button === 1) return "middle";
  if (button === 2) return "right";
  return "left";
}

function computeModifiers(e: KeyboardEvent): number {
  return (
    (e.altKey ? 1 : 0) |
    (e.ctrlKey ? 2 : 0) |
    (e.metaKey ? 4 : 0) |
    (e.shiftKey ? 8 : 0)
  );
}

function onPointerMove(e: MouseEvent): void {
  const { x, y } = mapCoords(e);
  pendingMove = { x, y, buttons: e.buttons };
  if (moveRaf) return;
  moveRaf = requestAnimationFrame(() => {
    moveRaf = 0;
    if (!pendingMove) return;
    const m = pendingMove;
    pendingMove = null;
    void sendInput({ type: "mouse", action: "move", x: m.x, y: m.y, buttons: m.buttons });
  });
}

function onPointerDown(e: MouseEvent): void {
  canvasRef.value?.focus();
  const { x, y } = mapCoords(e);
  void sendInput({
    type: "mouse",
    action: "down",
    x,
    y,
    button: mapMouseButton(e.button),
    clickCount: e.detail || 1,
    buttons: e.buttons,
  });
}

function onPointerUp(e: MouseEvent): void {
  const { x, y } = mapCoords(e);
  void sendInput({
    type: "mouse",
    action: "up",
    x,
    y,
    button: mapMouseButton(e.button),
    clickCount: e.detail || 1,
    buttons: e.buttons,
  });
}

function onWheel(e: WheelEvent): void {
  const { x, y } = mapCoords(e);
  void sendInput({ type: "wheel", x, y, deltaX: e.deltaX, deltaY: e.deltaY });
}

function onKeyDown(e: KeyboardEvent): void {
  if (composing.value) return;
  e.preventDefault();
  void sendInput({
    type: "key",
    action: "down",
    key: e.key,
    code: e.code,
    text: e.key.length === 1 ? e.key : undefined,
    modifiers: computeModifiers(e),
  });
}

function onKeyUp(e: KeyboardEvent): void {
  if (composing.value) return;
  e.preventDefault();
  void sendInput({
    type: "key",
    action: "up",
    key: e.key,
    code: e.code,
    modifiers: computeModifiers(e),
  });
}

function onCompositionEnd(e: CompositionEvent): void {
  composing.value = false;
  if (e.data) {
    void sendInput({ type: "text", text: e.data });
  }
}

async function runNavigate(targetUrl: string): Promise<void> {
  if (!uiCdp) return;
  navError.value = "";
  localLoading.value = true;
  try {
    await uiCdp.navigate(props.sessionId, targetUrl, getViewportMetrics());
  } catch (err) {
    navError.value = err instanceof Error ? err.message : String(err);
  } finally {
    localLoading.value = false;
  }
}

function submitUrl(): void {
  const trimmed = urlInput.value.trim();
  if (!trimmed) return;
  void runNavigate(trimmed);
}

function navigateTo(url: string): void {
  void runNavigate(url);
}
</script>

<template>
  <div class="harness-cdp-browser">
    <div class="harness-cdp-toolbar">
      <button
        class="harness-cdp-btn"
        :disabled="!tab?.canGoBack"
        title="Back"
        @click="uiCdp?.goBack(sessionId)"
      >
        <span class="i-codicon-arrow-left" />
      </button>
      <button
        class="harness-cdp-btn"
        :disabled="!tab?.canGoForward"
        title="Forward"
        @click="uiCdp?.goForward(sessionId)"
      >
        <span class="i-codicon-arrow-right" />
      </button>
      <button
        class="harness-cdp-btn"
        title="Reload"
        @click="uiCdp?.reload(sessionId)"
      >
        <span class="i-codicon-refresh" />
      </button>
      <input
        v-model="urlInput"
        class="harness-cdp-url"
        placeholder="Enter URL (e.g. https://example.com)"
        @keydown.enter.prevent="submitUrl"
      />
    </div>
    <div class="harness-cdp-progress-track">
      <div v-if="isLoading" class="harness-cdp-loading-bar" />
    </div>
    <div v-if="navError" class="harness-cdp-error">
      <span>{{ navError }}</span>
      <button type="button" class="harness-cdp-error-close" @click="navError = ''">×</button>
    </div>
    <div ref="viewportRef" class="harness-cdp-viewport">
      <canvas
        ref="canvasRef"
        tabindex="0"
        class="harness-cdp-canvas"
        @mousemove="onPointerMove"
        @mousedown="onPointerDown"
        @mouseup="onPointerUp"
        @wheel.prevent="onWheel"
        @keydown="onKeyDown"
        @keyup="onKeyUp"
        @compositionstart="composing = true"
        @compositionend="onCompositionEnd"
        @contextmenu.prevent
      />
      <div v-if="showStartPage" class="harness-cdp-start">
        <div class="harness-cdp-start-card">
          <h2 class="harness-cdp-start-title">Backend Browser (CDP)</h2>
          <p class="harness-cdp-start-sub">
            Runs in backend Chromium and streams live frames over CDP Screencast.
          </p>
          <div class="harness-cdp-start-form">
            <input
              v-model="urlInput"
              class="harness-cdp-start-input"
              placeholder="Search or enter website URL..."
              @keydown.enter.prevent="submitUrl"
            />
            <button type="button" class="harness-cdp-start-btn" @click="submitUrl">
              Open
            </button>
          </div>
          <div class="harness-cdp-start-links">
            <button
              v-for="link in quickLinks"
              :key="link.url"
              type="button"
              class="harness-cdp-start-link"
              @click="navigateTo(link.url)"
            >
              <span class="harness-cdp-start-link-title">{{ link.title }}</span>
              <span class="harness-cdp-start-link-url">{{ link.url.replace(/^https?:\/\//, "") }}</span>
            </button>
          </div>
        </div>
      </div>
      <div v-else-if="!hasFrame" class="harness-cdp-empty">
        Connecting to backend Chromium screencast...
      </div>
    </div>
  </div>
</template>

<style scoped>
.harness-cdp-browser {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  background: var(--h-bg);
  color: var(--h-fg);
}
.harness-cdp-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  background: var(--h-surface);
  border-bottom: 1px solid var(--h-border);
  flex-shrink: 0;
}
.harness-cdp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--h-fg);
  cursor: pointer;
}
.harness-cdp-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.harness-cdp-btn:not(:disabled):hover {
  background: var(--h-hover);
}
.harness-cdp-url {
  flex: 1;
  height: 24px;
  padding: 0 8px;
  border-radius: 3px;
  border: 1px solid var(--h-control-border);
  background: var(--h-input);
  color: var(--h-fg);
  font-size: 12px;
  outline: none;
}
.harness-cdp-url:focus {
  border-color: var(--h-selection-border);
}
.harness-cdp-progress-track {
  position: relative;
  height: 2px;
  flex-shrink: 0;
  background: transparent;
  overflow: hidden;
}
.harness-cdp-loading-bar {
  position: absolute;
  inset: 0;
  width: 40%;
  background: var(--h-primary, #007acc);
  animation: harness-cdp-indeterminate 1.2s ease-in-out infinite;
}
@keyframes harness-cdp-indeterminate {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(350%); }
}
.harness-cdp-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px;
  font-size: 12px;
  background: rgba(220, 38, 38, 0.12);
  color: var(--h-error, #ef4444);
  border-bottom: 1px solid var(--h-border);
}
.harness-cdp-error-close {
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 14px;
}
.harness-cdp-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--h-bg);
}
.harness-cdp-canvas {
  width: 100%;
  height: 100%;
  object-fit: contain;
  outline: none;
  cursor: default;
}
.harness-cdp-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--h-muted);
  pointer-events: none;
}
.harness-cdp-start {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--h-bg);
}
.harness-cdp-start-card {
  width: 100%;
  max-width: 520px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.harness-cdp-start-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--h-strong);
}
.harness-cdp-start-sub {
  margin: 0;
  font-size: 12px;
  color: var(--h-muted);
}
.harness-cdp-start-form {
  display: flex;
  gap: 8px;
}
.harness-cdp-start-input {
  flex: 1;
  height: 30px;
  padding: 0 10px;
  border-radius: 4px;
  border: 1px solid var(--h-control-border);
  background: var(--h-input);
  color: var(--h-fg);
  font-size: 12px;
  outline: none;
}
.harness-cdp-start-input:focus {
  border-color: var(--h-selection-border);
}
.harness-cdp-start-btn {
  height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: 4px;
  background: var(--h-primary, #007acc);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.harness-cdp-start-links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.harness-cdp-start-link {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px;
  border-radius: 4px;
  border: 1px solid var(--h-border);
  background: var(--h-surface);
  color: var(--h-fg);
  cursor: pointer;
  text-align: left;
}
.harness-cdp-start-link:hover {
  border-color: var(--h-selection-border);
}
.harness-cdp-start-link-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--h-strong);
}
.harness-cdp-start-link-url {
  font-size: 11px;
  color: var(--h-muted);
}
</style>
