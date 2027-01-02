<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: IconButton, ActionBar. Adaptation: compact timestamp, copy and reuse actions with a full-width hover area below the prompt, without layout height. -->
<script lang="ts">
const clockFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const sameYearFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const fullFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
</script>

<script setup lang="ts">
import { extractText, TextBlock, type UserMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton, ImageLightbox, useCopyAction } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, nextTick, onScopeDispose, reactive, ref, useId, watch } from "vue";
import { ChatInlineBlockSlot, ChatPromptActionsSlot } from "../slots.ts";
import { getMessageImages } from "../transcript.ts";
import { ChatTimestampField } from "../types.ts";
import { useImageSrc } from "../imageSrc.ts";

const props = defineProps<{
  message: UserMessage;
  sessionId?: SessionId;
}>();

const unavailableImages = reactive(new Set<string>());
const failedImageUrls = reactive(new Set<string>());
const imageSrc = useImageSrc(unavailableImages);
const notifications = useService(UiNotificationService);
const messageText = computed(() => extractText(props.message.content));
const textBlocks = computed(() =>
  props.message.content.filter((block): block is TextBlock => block instanceof TextBlock),
);
const now = ref(Date.now());
const timestamp = computed(() => {
  const raw = props.message.meta.get(ChatTimestampField);
  if (raw === undefined) return undefined;
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return undefined;
  const today = new Date(now.value);
  const sameYear = date.getFullYear() === today.getFullYear();
  const sameDay =
    sameYear && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  const clock = clockFormatter.format(date);
  const sameYearLabel = sameYearFormatter.format(date);
  const fullLabel = fullFormatter.format(date);
  return {
    iso: date.toISOString(),
    label: sameDay ? clock : sameYear ? sameYearLabel : fullLabel,
    title: fullLabel,
  };
});
const { copied, copyText: copyPrompt } = useCopyAction({
  key: () => [props.message.id, messageText.value],
  onError: () => notifications.error("Clipboard is not available in this browser"),
});

function copyText() {
  void copyPrompt(messageText.value);
}

const rawImages = computed(() => getMessageImages(props.message));
const attachments = computed(() => rawImages.value.map((image, sourceIndex) => ({
  image,
  sourceIndex,
  url: imageSrc(image),
  failed: Boolean(image.fileId && unavailableImages.has(image.fileId)),
})));
const images = computed(() =>
  attachments.value.flatMap(({ image, sourceIndex, url }) => {
    return url && !failedImageUrls.has(url) ? [{ url, filename: image.filename, sourceIndex }] : [];
  }),
);
const previewSourceIndex = ref(-1);
const imageIndex = computed({
  get: () => images.value.findIndex((image) => image.sourceIndex === previewSourceIndex.value),
  set: (index: number) => {
    previewSourceIndex.value = images.value[index]?.sourceIndex ?? -1;
  },
});
const textId = useId();
const text = ref<HTMLElement>();
const previewLines = 6;
const expanded = ref(false);
const canExpand = ref(false);

function retryImage(id: string | undefined) {
  if (id) unavailableImages.delete(id);
}

async function retryImageUrl(url: string, sourceIndex: number, event: MouseEvent) {
  const container = (event.currentTarget as HTMLElement).parentElement;
  failedImageUrls.delete(url);
  await nextTick();
  container?.querySelector<HTMLButtonElement>(`[data-image-index="${sourceIndex}"]`)
    ?.focus({ preventScroll: true });
}

async function expandPrompt() {
  expanded.value = true;
  await nextTick();
  text.value?.focus({ preventScroll: true });
}

watch(text, (element, _, onCleanup) => {
  if (!element) {
    canExpand.value = false;
    return;
  }
  let cachedLineHeight: number | undefined;
  const measure = () => {
    cachedLineHeight ??= Number.parseFloat(getComputedStyle(element).lineHeight);
    canExpand.value = element.scrollHeight > previewLines * cachedLineHeight + 1;
  };
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});
</script>

<template>
  <div class="u-turn" @mouseenter="now = Date.now()" @focusin="now = Date.now()">
    <div class="u-bub">
      <div v-if="attachments.length" class="prompt-images">
        <template v-for="item in attachments" :key="item.sourceIndex">
          <button
            v-if="item.url && failedImageUrls.has(item.url)"
            type="button"
            class="prompt-image-status prompt-image-retry"
            :aria-label="`Retry ${item.image.filename || `image ${item.sourceIndex + 1}`}`"
            @click="retryImageUrl(item.url, item.sourceIndex, $event)"
          >
            <span class="i-codicon-refresh" aria-hidden="true" />
            <span>Retry {{ item.image.filename || `image ${item.sourceIndex + 1}` }}</span>
          </button>
          <button
            v-else-if="item.url"
            type="button"
            class="prompt-image"
            :data-image-index="item.sourceIndex"
            :aria-label="`Preview ${item.image.filename || `image ${item.sourceIndex + 1}`}`"
            @click="previewSourceIndex = item.sourceIndex"
          >
            <img :src="item.url" alt="" @error="failedImageUrls.add(item.url)" />
          </button>
          <button
            v-else-if="item.failed"
            type="button"
            class="prompt-image-status prompt-image-retry"
            :aria-label="`Retry ${item.image.filename || `image ${item.sourceIndex + 1}`}`"
            @click="retryImage(item.image.fileId)"
          >
            <span class="i-codicon-refresh" aria-hidden="true" />
            <span>Retry {{ item.image.filename || `image ${item.sourceIndex + 1}` }}</span>
          </button>
          <span v-else class="prompt-image-status" role="status">
            <span class="i-codicon-loading animate-spin" aria-hidden="true" />
            <span>Loading {{ item.image.filename || `image ${item.sourceIndex + 1}` }}…</span>
          </span>
        </template>
        <ImageLightbox
          v-model:index="imageIndex"
          :images="images"
          @close="imageIndex = -1"
        />
      </div>
      <div v-if="messageText" :class="{ 'prompt-preview': !expanded }">
        <div :id="textId" ref="text" class="u-text" tabindex="-1">
          <ChatInlineBlockSlot
            v-for="(block, index) in textBlocks"
            :key="index"
            :block="block"
            :session-id="sessionId"
          >
            {{ block.text }}
          </ChatInlineBlockSlot>
        </div>
      </div>
      <button
        v-if="messageText && canExpand && !expanded"
        type="button"
        class="text-button prompt-toggle"
        :aria-controls="textId"
        aria-expanded="false"
        @click="expandPrompt"
      >
        Show more
      </button>
    </div>
    <div v-if="messageText || rawImages.length" class="prompt-actions">
      <time v-if="timestamp" class="prompt-time" :datetime="timestamp.iso" :title="timestamp.title">
        {{ timestamp.label }}
      </time>
      <IconButton
        v-if="messageText"
        :icon="copied ? 'i-codicon-check' : 'i-codicon-copy'"
        :label="copied ? 'Prompt copied' : 'Copy prompt'"
        @click="copyText"
      />
      <ChatPromptActionsSlot :message="message" :session-id="sessionId" />
      <span class="sr-only" role="status">{{ copied ? "Prompt copied" : "" }}</span>
    </div>
  </div>
</template>

<style scoped>
.u-turn {
  position: relative;
  user-select: text;
  -webkit-user-select: text;
}

.prompt-preview {
  max-height: calc(v-bind(previewLines) * 1lh);
  overflow: hidden;
}

.prompt-toggle {
  display: block;
  margin-top: 4px;
  padding: 1px 0;
  color: var(--accent);
  font-size: 12px;
  user-select: none;
  -webkit-user-select: none;
}

.prompt-actions {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  padding-top: 2px;
  height: 20px;
  opacity: 0;
  transition: opacity 140ms ease-out;
  user-select: none;
  -webkit-user-select: none;
}

.prompt-time {
  color: var(--subtle);
  font-size: 11px;
  white-space: nowrap;
}

.prompt-actions :deep(.icon-button) {
  width: 18px;
  height: 18px;
  font-size: 12px;
}

.u-turn:hover .prompt-actions,
.u-turn:focus-within .prompt-actions {
  opacity: 1;
  pointer-events: auto;
}

.prompt-images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  user-select: none;
  -webkit-user-select: none;
}

.prompt-images:has(+ div) {
  margin-bottom: 6px;
}

.prompt-image {
  width: 56px;
  height: 56px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--control-border);
  border-radius: 6px;
  cursor: zoom-in;
}

.prompt-image:hover {
  border-color: var(--accent);
}

.prompt-image-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 56px;
  max-width: 180px;
  padding: 8px;
  border: 1px solid var(--control-border);
  border-radius: 6px;
  color: var(--muted);
  font-size: 11px;
  overflow-wrap: anywhere;
  text-align: left;
}

.prompt-image-status > span:first-child {
  flex-shrink: 0;
}

.prompt-image-retry:hover {
  color: var(--strong);
  border-color: var(--accent);
}

.prompt-image img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

@media (hover: none) {
  .prompt-actions {
    position: static;
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .prompt-actions {
    transition: none;
  }
}

.u-turn {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  width: 100%;
}
.u-bub {
  max-width: min(620px, 80%);
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--strong);
  border-radius: 12px;
  padding: 9px 13px;
  font-size: 13px;
  line-height: 1.55;
  user-select: text;
  -webkit-user-select: text;
}
.u-atts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}
.attachment-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  font-size: 11px;
  border-radius: 5px;
  background: var(--surface);
  border: 1px solid var(--control-border);
  color: var(--fg);
}
.u-text-wrap {
  position: relative;
}
.u-text {
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
  -webkit-user-select: text;
}
.u-text-wrap.is-clamped .u-text {
  max-height: calc(8 * 1.55em);
  overflow: hidden;
  mask-image: linear-gradient(to bottom, #000 65%, transparent 100%);
}
.u-text-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  padding: 0;
  font-size: 11px;
  color: var(--accent);
}
.u-meta {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  margin-top: 4px;
  min-height: 20px;
  opacity: 0;
  transition: opacity 0.14s ease-out;
}
.u-turn:hover .u-meta,
.u-turn:focus-within .u-meta {
  opacity: 1;
}
.u-meta :deep(.icon-button) {
  width: 20px;
  height: 20px;
  font-size: 13px;
}
.msg-time {
  font-size: 11px;
  color: var(--subtle);
}
.u-images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}
.u-image-thumb {
  width: 72px;
  height: 72px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
  background: var(--surface);
  cursor: zoom-in;
}
.u-image-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
