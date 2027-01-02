<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { UiComposerService } from "@harness/chat-composer/ui";
import { TextBlock } from "@harness/llm";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { useOptionalService, useService } from "@harness/ui-di";
import { MarkdownCodeBlock } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiThemeService } from "@harness/ui-theme";
import { extractVisualTitle } from "../contract.ts";
import { assembleVisualDocument, readVisualTheme } from "./document.ts";
import { UiVisualService } from "./service.ts";

const MIN_HEIGHT = 140;
const MAX_INLINE_HEIGHT = 680;

const props = defineProps<{
  readonly path?: string;
  readonly inlineHtml?: string;
}>();

const visual = useService(UiVisualService);
const chatManager = useService(UiChatManagerService);
const sessions = useOptionalService(UiSessionManagerService);
const notifications = useService(UiNotificationService);
const uiTheme = useOptionalService(UiThemeService);

const cardRef = ref<HTMLElement | null>(null);
const iframeRef = ref<HTMLIFrameElement | null>(null);
const channel = crypto.randomUUID();

const html = ref<string | undefined>(props.inlineHtml);
const resolvedPath = ref<string | undefined>(props.path);
const title = ref(
  props.inlineHtml
    ? extractVisualTitle(props.inlineHtml)
    : props.path?.split(/[\\/]/).pop() || "Visualization",
);
const loading = ref(false);
const loadError = ref<string | undefined>(undefined);
const showSource = ref(false);
const isFullscreen = ref(false);
const contentHeight = ref(320);
const runtimeErrors = ref<string[]>([]);

let currentTheme = readVisualTheme();
function pushTheme() {
  const next = readVisualTheme();
  currentTheme = next;
  iframeRef.value?.contentWindow?.postMessage({ channel, type: "theme", ...next }, "*");
}
const themeObserver = new MutationObserver(pushTheme);

watch(() => [uiTheme?.theme.value, uiTheme?.name.value], pushTheme, { flush: "post" });

const srcdoc = computed(() => {
  if (!html.value) return "";
  return assembleVisualDocument(html.value, currentTheme, channel);
});

const iframeStyle = computed(() =>
  isFullscreen.value ? { height: "100%" } : { height: `${contentHeight.value}px` },
);

async function loadFromDisk(force = false) {
  if (!props.path) return;
  loading.value = true;
  loadError.value = undefined;
  if (force) runtimeErrors.value = [];
  try {
    const doc = await visual.readFile(props.path, undefined, force);
    html.value = doc.html;
    title.value = doc.title;
    resolvedPath.value = doc.path;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    loadError.value = msg;
    if (force) notifications.error(msg);
  } finally {
    loading.value = false;
  }
}

function toggleFullscreen() {
  const el = cardRef.value as (HTMLElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
  if (!el) return;
  if (isFullscreen.value) {
    el.hidePopover?.();
    isFullscreen.value = false;
  } else {
    el.showPopover?.();
    isFullscreen.value = true;
  }
}

function handlePopoverToggle(event: Event) {
  const toggleEvent = event as ToggleEvent;
  isFullscreen.value = toggleEvent.newState === "open";
}

function sendToSession(text: string) {
  const sessionId = sessions?.activeId.value;
  if (!sessionId) return;
  const composer = chatManager.scope(sessionId).getOptional(UiComposerService);
  if (!composer) return;
  void composer.send([TextBlock.create({ text })]);
}

function handleFixErrors() {
  const errors = runtimeErrors.value.slice(0, 5).join("\n");
  const target = resolvedPath.value ? `\`${resolvedPath.value}\`` : "the visualization";
  sendToSession(
    `Fix the runtime errors in ${target}:\n\`\`\`\n${errors}\n\`\`\``,
  );
}

function handleMessage(event: MessageEvent) {
  if (event.source !== iframeRef.value?.contentWindow) return;
  const data = event.data;
  if (!data || data.channel !== channel) return;

  if (data.type === "resize" && typeof data.height === "number" && Number.isFinite(data.height)) {
    contentHeight.value = Math.max(MIN_HEIGHT, Math.min(MAX_INLINE_HEIGHT, Math.ceil(data.height)));
    return;
  }

  if (data.type === "error" && typeof data.message === "string") {
    if (!runtimeErrors.value.includes(data.message)) {
      runtimeErrors.value = [...runtimeErrors.value, data.message].slice(-10);
    }
    return;
  }

  if (data.type === "open-link" && typeof data.url === "string") {
    window.open(data.url, "_blank", "noopener,noreferrer");
    return;
  }

  if (data.type === "send-prompt" && typeof data.text === "string") {
    if (navigator.userActivation?.isActive ?? true) {
      sendToSession(data.text);
    }
  }
}

watch(
  [iframeRef, srcdoc],
  ([frame, doc]) => {
    if (!frame || !doc) return;
    if (frame.srcdoc !== doc) {
      runtimeErrors.value = [];
      frame.srcdoc = doc;
    }
  },
  { flush: "post" },
);

watch(
  () => [props.path, props.inlineHtml] as const,
  ([nextPath, nextInline]) => {
    if (nextInline !== undefined) {
      html.value = nextInline;
      title.value = extractVisualTitle(nextInline);
      resolvedPath.value = undefined;
      loadError.value = undefined;
    } else if (nextPath) {
      void loadFromDisk(false);
    }
  },
);

onMounted(() => {
  window.addEventListener("message", handleMessage);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme", "style"],
  });
  if (props.path && props.inlineHtml === undefined) {
    void loadFromDisk(false);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("message", handleMessage);
  themeObserver.disconnect();
});
</script>

<template>
  <div
    ref="cardRef"
    class="visual-card"
    :class="{ 'is-fullscreen': isFullscreen }"
    popover="manual"
    @toggle="handlePopoverToggle"
  >
    <div class="visual-header">
      <div class="visual-title-group">
        <span class="i-codicon-graph visual-icon" aria-hidden="true" />
        <span class="visual-title">{{ title }}</span>
        <span v-if="resolvedPath" class="visual-path" :title="resolvedPath">{{ resolvedPath }}</span>
      </div>
      <div class="visual-actions">
        <button
          v-if="path"
          type="button"
          class="visual-btn"
          title="Reload from disk"
          :disabled="loading"
          @click="loadFromDisk(true)"
        >
          <span class="i-codicon-refresh" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="visual-btn"
          :class="{ active: showSource }"
          :title="showSource ? 'Show preview' : 'View source'"
          @click="showSource = !showSource"
        >
          <span class="i-codicon-code" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="visual-btn"
          :title="isFullscreen ? 'Exit fullscreen' : 'Fullscreen'"
          @click="toggleFullscreen"
        >
          <span :class="isFullscreen ? 'i-codicon-screen-normal' : 'i-codicon-screen-full'" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div v-if="loadError" class="visual-status is-error">{{ loadError }}</div>
    <div v-else-if="loading && !html" class="visual-status">Loading visualization...</div>

    <div v-else-if="showSource && html" class="visual-source">
      <MarkdownCodeBlock :code="html" lang="html" :framed="false" />
    </div>

    <iframe
      v-else-if="srcdoc"
      ref="iframeRef"
      class="visual-frame"
      :style="iframeStyle"
      sandbox="allow-scripts allow-forms"
      referrerpolicy="no-referrer"
      :title="title"
    />

    <div v-if="runtimeErrors.length > 0 && !showSource" class="visual-errors">
      <div class="visual-errors-header">
        <span>{{ runtimeErrors.length }} runtime error(s)</span>
        <button type="button" class="visual-fix-btn" @click="handleFixErrors">
          Fix with AI
        </button>
      </div>
      <pre class="visual-errors-body">{{ runtimeErrors.join("\n") }}</pre>
    </div>
  </div>
</template>

<style scoped>
.visual-card {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  margin: 8px 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface, var(--bg));
  color: var(--fg);
  overflow: hidden;
}

.visual-card.is-fullscreen {
  position: fixed;
  inset: 16px;
  width: auto;
  height: auto;
  margin: 0;
  z-index: 1000;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.4);
}

.visual-card::backdrop {
  background: rgba(0, 0, 0, 0.5);
}

.visual-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--surface, var(--bg));
  min-height: 32px;
}

.visual-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.visual-icon {
  flex-shrink: 0;
  opacity: 0.8;
}

.visual-title {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.visual-path {
  font-size: 11px;
  color: var(--muted);
  font-family: var(--font-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.visual-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.visual-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.visual-btn:hover:not(:disabled),
.visual-btn.active {
  background: var(--hover, rgba(128, 128, 128, 0.14));
  color: var(--fg);
}

.visual-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.visual-frame {
  width: 100%;
  border: none;
  display: block;
  flex: 1 1 auto;
  background: var(--bg);
}

.visual-source {
  margin: 0;
  padding: 12px;
  max-height: 480px;
  overflow: auto;
  background: var(--code, var(--bg));
}

.visual-card.is-fullscreen .visual-source {
  flex: 1 1 auto;
  max-height: none;
}

.visual-status {
  padding: 16px;
  font-size: 12px;
  color: var(--muted);
}

.visual-status.is-error {
  color: var(--red, #f48771);
}

.visual-errors {
  border-top: 1px solid var(--border);
  background: rgba(244, 135, 113, 0.08);
  padding: 6px 10px;
  font-size: 12px;
}

.visual-errors-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--red, #f48771);
  font-weight: 500;
}

.visual-fix-btn {
  padding: 2px 8px;
  font-size: 11px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--surface, var(--bg));
  color: var(--fg);
  cursor: pointer;
}

.visual-fix-btn:hover {
  border-color: var(--accent);
}

.visual-errors-body {
  margin: 4px 0 0;
  max-height: 100px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--muted);
  white-space: pre-wrap;
}
</style>
