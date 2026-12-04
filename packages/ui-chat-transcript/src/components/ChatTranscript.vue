<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { AssistantMessage, Message, ToolResultMessage, UserMessage } from "@harness/llm";
import { Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import type { UiChatTranscriptService } from "../index.ts";
import { ChatMessageSlot } from "../slots.ts";
import { getMessageText, groupTranscriptMessages } from "../transcript.ts";
import AssistantMessageView from "./AssistantMessageView.vue";
import RunStopMessageView, { type RunStopMessageData } from "./RunStopMessageView.vue";
import UserMessageView from "./UserMessageView.vue";

function isRunStopMessage(value: unknown): value is Message & RunStopMessageData {
  return (
    typeof value === "object" &&
    value !== null &&
    "stopReason" in value &&
    typeof (value as { stopReason: unknown }).stopReason === "string"
  );
}

const props = defineProps<{
  readonly sessionId: string;
  readonly transcript?: UiChatTranscriptService;
  readonly notice?: string;
  readonly isRunning?: boolean;
  readonly queuedCount?: number;
  readonly canEditUserMessage?: boolean;
}>();

const emit = defineEmits<{
  "edit-user-message": [message: UserMessage];
  "message-contextmenu": [message: Message | undefined, event: MouseEvent | KeyboardEvent];
  "remember-menu-focus": [event: PointerEvent];
}>();

const notifications = useService(UiNotificationService);

const PAGE_SIZE = 30;
const visibleCount = ref(PAGE_SIZE);
const olderRequest = ref<symbol>();
const loadingOlder = computed(() => olderRequest.value !== undefined);

const transcriptEl = ref<HTMLElement>();
const messageFlowEl = ref<HTMLElement>();
const follow = ref(true);
const showJumpPill = ref(false);
const hasTranscriptOverflow = ref(false);

const messages = computed(() => props.transcript?.messages.value ?? []);
const groupedMessages = computed(() => groupTranscriptMessages(messages.value));
const toolResults = computed(() => {
  const results = new Map<string, ToolResultMessage>();
  for (const message of messages.value) {
    if (message instanceof ToolResultMessage) results.set(message.toolCallId, message);
  }
  return results;
});
const visibleMessages = computed(() => groupedMessages.value.slice(-visibleCount.value));
const showPendingThinking = computed(() => {
  if (!(props.transcript?.isRunning.value ?? props.isRunning)) return false;
  const last = visibleMessages.value.at(-1)?.message;
  return !last || !props.transcript?.isStreaming(last);
});
const hasOlderMessages = computed(
  () =>
    groupedMessages.value.length > visibleCount.value || (props.transcript?.hasMoreMessages() ?? false),
);

watch(
  [transcriptEl, messageFlowEl],
  ([viewport, content], _previous, onCleanup) => {
    if (!viewport || !content) return;
    let previousSize = viewport.getBoundingClientRect();
    const measure = async () => {
      // A scrollbar changes clientWidth without resizing the conversation.
      const size = viewport.getBoundingClientRect();
      const resized = previousSize.width !== size.width || previousSize.height !== size.height;
      previousSize = size;
      hasTranscriptOverflow.value = content.getBoundingClientRect().height > viewport.clientHeight;
      if (!hasTranscriptOverflow.value) {
        showJumpPill.value = false;
      } else if (resized && follow.value && !loadingOlder.value) {
        await nextTick();
        if (transcriptEl.value === viewport && follow.value && !loadingOlder.value) {
          viewport.scrollTop = viewport.scrollHeight;
        }
      }
      if (transcriptEl.value === viewport) updateJumpPill(viewport);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    void measure();
    const onSelectionChange = () => {
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && viewport.contains(selection.anchorNode)) {
        follow.value = false;
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    onCleanup(() => {
      observer.disconnect();
      document.removeEventListener("selectionchange", onSelectionChange);
    });
  },
  { flush: "post" },
);

async function loadOlderMessages(event?: MouseEvent) {
  const transcriptService = props.transcript;
  if (!transcriptService || loadingOlder.value || !hasOlderMessages.value) return;
  const el = transcriptEl.value;
  const button =
    event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : undefined;
  const restoreFocus = button !== undefined && button === document.activeElement;
  const request = Symbol();
  olderRequest.value = request;
  const isCurrent = () => olderRequest.value === request && props.transcript === transcriptService;
  const prevScrollHeight = el?.scrollHeight ?? 0;
  const prevScrollTop = el?.scrollTop ?? 0;
  try {
    if (messages.value.length > visibleCount.value) {
      visibleCount.value = Math.min(messages.value.length, visibleCount.value + PAGE_SIZE);
    } else {
      const added = await transcriptService.loadOlder();
      if (!isCurrent()) return;
      if (added > 0) visibleCount.value += added;
    }
    if (el) {
      await nextTick();
      if (isCurrent() && transcriptEl.value === el) {
        el.scrollTop = prevScrollTop + (el.scrollHeight - prevScrollHeight);
      }
    }
  } catch {
    if (isCurrent()) notifications.error("Earlier messages could not be loaded");
  } finally {
    const shouldRestoreFocus = restoreFocus && isCurrent();
    if (olderRequest.value === request) olderRequest.value = undefined;
    if (shouldRestoreFocus) {
      await nextTick();
      if (
        !loadingOlder.value &&
        transcriptService === props.transcript &&
        transcriptEl.value === el &&
        document.activeElement === document.body
      ) {
        (button?.isConnected ? button : el)?.focus({ preventScroll: true });
      }
    }
  }
}

function distanceToLatest(el: HTMLElement) {
  const latest = el.querySelector(".message-flow > :last-child");
  return latest
    ? latest.getBoundingClientRect().bottom - el.getBoundingClientRect().top - el.clientHeight
    : 0;
}

async function onTranscriptDisclosure(event: MouseEvent | KeyboardEvent) {
  const viewport = transcriptEl.value;
  if (!viewport || !(event.target instanceof Element)) return;
  const control = event.target.closest<HTMLElement>('button, [role="button"]');
  if (!control?.hasAttribute("aria-expanded") || !control.hasAttribute("aria-controls")) return;
  if (event instanceof KeyboardEvent && control instanceof HTMLButtonElement) return;

  // Bubbling runs after the local toggle, but before Vue patches the layout.
  const top = control.getBoundingClientRect().top;
  follow.value = false;
  await nextTick();
  if (transcriptEl.value === viewport && viewport.contains(control)) {
    viewport.scrollTop += control.getBoundingClientRect().top - top;
    updateJumpPill(viewport);
  }
}

function onTranscriptKeydown(event: KeyboardEvent) {
  if (["ArrowUp", "PageUp", "Home"].includes(event.key)) follow.value = false;
  if (event.key === "Enter" || event.key === " ") void onTranscriptDisclosure(event);
}

function onTranscriptScroll(event: Event) {
  const el = event.target as HTMLElement | null;
  if (!el) return;
  const distance = distanceToLatest(el);
  const selection = document.getSelection();
  const selecting = selection && !selection.isCollapsed && el.contains(selection.anchorNode);
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 1 && !selecting) follow.value = true;
  else if (distance >= 80) follow.value = false;
  updateJumpPill(el);
  if (el.scrollTop < 120 && hasOlderMessages.value) {
    void loadOlderMessages();
  }
}

function updateJumpPill(el: HTMLElement) {
  const distance = distanceToLatest(el);
  if (distance > 180) showJumpPill.value = true;
  else if (distance <= 80) showJumpPill.value = false;
}

function scrollToBottom(focusViewport = false) {
  follow.value = true;
  showJumpPill.value = false;
  if (transcriptEl.value) {
    transcriptEl.value.scrollTop = transcriptEl.value.scrollHeight;
    if (focusViewport) transcriptEl.value.focus({ preventScroll: true });
  }
}

watch(
  () => props.transcript,
  () => {
    olderRequest.value = undefined;
    visibleCount.value = PAGE_SIZE;
    follow.value = true;
    showJumpPill.value = false;
  },
);

onBeforeUnmount(() => {
  olderRequest.value = undefined;
});

watch(
  () => {
    const last = messages.value.at(-1);
    return [
      props.sessionId,
      messages.value.length,
      last?.id,
      last ? getMessageText(last) : "",
      props.notice ?? "",
      props.queuedCount ?? 0,
      showPendingThinking.value,
    ];
  },
  async () => {
    const viewport = transcriptEl.value;
    const content = messageFlowEl.value;
    if (!follow.value || loadingOlder.value || !viewport || !content) return;
    hasTranscriptOverflow.value = content.getBoundingClientRect().height > viewport.clientHeight;
    await nextTick();
    if (follow.value && !loadingOlder.value && transcriptEl.value === viewport) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  },
  { flush: "post" },
);

defineExpose({
  scrollToBottom,
  visibleMessages,
  messages,
});
</script>

<template>
  <div class="transcript-viewport">
    <div
      ref="transcriptEl"
      class="transcript"
      :class="{ 'has-overflow': hasTranscriptOverflow }"
      role="region"
      aria-label="Messages"
      tabindex="0"
      @scroll="onTranscriptScroll"
      @pointerdown.capture="emit('remember-menu-focus', $event)"
      @click="onTranscriptDisclosure"
      @wheel.passive="$event.deltaY < 0 && (follow = false)"
      @contextmenu="emit('message-contextmenu', undefined, $event)"
      @keydown="emit('message-contextmenu', undefined, $event); onTranscriptKeydown($event)"
    >
      <div ref="messageFlowEl" class="message-flow">
        <div v-if="hasOlderMessages" class="flex justify-center py-2">
          <button
            type="button"
            class="work-pill"
            :disabled="loadingOlder"
            @click="loadOlderMessages"
          >
            {{ loadingOlder ? "Loading earlier messages…" : "Load earlier messages" }}
          </button>
        </div>
        <article
          v-for="entry in visibleMessages"
          :key="entry.id"
          class="chat-row"
          tabindex="-1"
          @contextmenu="emit('message-contextmenu', entry.message, $event)"
          @keydown.capture="emit('message-contextmenu', entry.message, $event)"
          :class="entry.message instanceof UserMessage ? 'user' : 'assistant'"
        >
          <ChatMessageSlot :message="entry.message">
            <RunStopMessageView
              v-if="isRunStopMessage(entry.message)"
              :message="entry.message"
            />
            <UserMessageView
              v-else-if="entry.message instanceof UserMessage"
              :message="entry.message"
              :on-edit="canEditUserMessage !== false ? (msg) => emit('edit-user-message', msg) : undefined"
            />
            <AssistantMessageView
              v-else-if="entry.message instanceof AssistantMessage"
              :message="entry.message"
              :steps="entry.steps"
              :tool-results="toolResults"
              :live-outputs="transcript?.liveToolOutputs.value"
              :streaming="transcript?.isStreaming(entry.message)"
              :active="transcript?.isActiveMessage(entry.message)"
              :session-id="sessionId"
            />
          </ChatMessageSlot>
        </article>
        <article v-if="showPendingThinking" class="chat-row assistant" tabindex="-1">
          <div class="a-msg">
            <div class="thinking-placeholder" role="status">Thinking…</div>
          </div>
        </article>
        <Notice v-if="notice" severity="error" class="chat-notice">{{ notice }}</Notice>
      </div>
    </div>

    <Transition name="jump-pill">
      <button v-if="showJumpPill" type="button" class="jump-pill" @click="scrollToBottom(true)">
        <span class="i-codicon-arrow-down" aria-hidden="true" />
        <span>Jump to latest</span>
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.transcript-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.transcript {
  flex: 1;
  overflow: auto;
  min-height: 0;
}

.transcript:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.transcript.has-overflow::after {
  content: "";
  display: block;
  height: 48px;
}

.message-flow {
  max-width: 780px;
  margin: 0 auto;
  padding: 18px 18px 0;
  display: flex;
  flex-direction: column;
}

.message-flow > * + * {
  margin-top: 18px;
}

.chat-notice {
  padding: 8px 0;
  line-height: 22px;
}

.jump-pill {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 99px;
  border: 1px solid var(--control-border);
  background: var(--surface);
  box-shadow: 0 4px 12px var(--shadow);
  font-size: 12px;
  color: var(--strong);
}

.jump-pill:hover {
  background: var(--raised);
}

.jump-pill-enter-active,
.jump-pill-leave-active {
  transition:
    opacity 0.16s ease-out,
    transform 0.16s ease-out;
}

.jump-pill-enter-from,
.jump-pill-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
}

.work-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: var(--surface);
  font-size: 11px;
  color: var(--muted);
}

.work-pill:hover {
  border-color: var(--control-border);
  color: var(--strong);
  background: var(--raised);
}

@media (prefers-reduced-motion: reduce) {
  .jump-pill-enter-active,
  .jump-pill-leave-active {
    transition: none;
  }
}

@container (max-width: 480px) {
  .message-flow {
    padding-inline: 12px;
  }
  :deep(.markdown) {
    font-size: 13px;
  }
}
</style>
