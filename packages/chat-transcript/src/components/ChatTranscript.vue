<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  AssistantMessage,
  IncompleteField,
  Message,
  type MessageId,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  type ToolCallId,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { Notice } from "@harness/ui-components-base";
import { useOptionalService, useScope, useService } from "@harness/ui-di";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiChatTranscriptService } from "../ui.ts";
import { ChatMessageSlot, ChatTranscriptTailSlot } from "../slots.ts";
import { getMessageText, groupTranscriptMessages, type TranscriptEntry } from "../transcript.ts";
import { NoticeMessage } from "../types.ts";
import AssistantMessageView from "./AssistantMessageView.vue";
import NoticeMessageView from "./NoticeMessageView.vue";
import RunStopMessageView from "./RunStopMessageView.vue";
import UserMessageView from "./UserMessageView.vue";
import WorkingIndicator from "./WorkingIndicator.vue";

const props = defineProps<{
  readonly sessionId: SessionId;
  readonly notice?: string;
  readonly queuedCount?: number;
  readonly isRunning?: boolean;
  readonly statusStep?: string;
  readonly suppressWorking?: boolean;
}>();

const emit = defineEmits<{
  "message-contextmenu": [message: Message | undefined, event: MouseEvent | KeyboardEvent];
  "remember-menu-focus": [event: PointerEvent];
}>();

const diScope = useScope();
const transcriptRef = computed(() => diScope.getOptional(UiChatTranscriptService));
const notifications = useService(UiNotificationService);
void useOptionalService(MarkdownHighlighterService)?.load();

const jumping = ref(false);

async function jumpToTurn(id: MessageId) {
  const transcript = transcriptRef.value;
  if (!transcript || jumping.value || loadingOlder.value) return;
  jumping.value = true;
  follow.value = false;
  try {
    while (!messages.value.some(message => message.id === id) && transcript.hasMoreMessages()) {
      const loaded = await loadOlderMessages();
      if (transcriptRef.value !== transcript || follow.value) return;
      if (!loaded) throw new Error("History could not be loaded");
    }
    const index = groupedMessages.value.findIndex(entry => entry.id === id);
    if (index < 0) throw new Error("Turn is no longer available");
    visibleCount.value = Math.max(visibleCount.value, groupedMessages.value.length - index);
    await nextTick();
    if (transcriptRef.value !== transcript) return;
    const viewport = transcriptEl.value;
    const target = viewport && [...viewport.querySelectorAll<HTMLElement>("[data-message-id]")]
      .find(el => el.dataset.messageId === id);
    if (viewport && target) {
      setTranscriptScrollTop(
        viewport,
        viewport.scrollTop + target.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
      );
      target.focus({ preventScroll: true });
      updateJumpPill(viewport);
      transcript.activeTurnId.value = id;
    }
  } catch {
    notifications.error("This turn could not be loaded");
  } finally {
    jumping.value = false;
  }
}

const PAGE_SIZE = 30;
const visibleCount = ref(PAGE_SIZE);
const olderRequest = ref<symbol>();
const loadingOlder = computed(() => olderRequest.value !== undefined);

const transcriptEl = ref<HTMLElement>();
const messageFlowEl = ref<HTMLElement>();
const olderSentinelEl = ref<HTMLElement>();
const follow = ref(true);
const showJumpPill = ref(false);
const hasTranscriptOverflow = ref(false);

const messages = computed(() => transcriptRef.value?.messages.value ?? []);
const groupedMessages = computed(() => groupTranscriptMessages(messages.value));
const toolResults = computed(() => {
  const results = new Map<ToolCallId, ToolResultMessage>();
  for (const message of messages.value) {
    if (message instanceof ToolResultMessage) results.set(message.toolCallId, message);
  }
  return results;
});
const visibleMessages = computed(() => groupedMessages.value.slice(-visibleCount.value));

function isEntryStreaming(entry: TranscriptEntry, index: number): boolean {
  if (!props.isRunning) return false;
  if (index !== visibleMessages.value.length - 1) return false;
  return entry.message instanceof AssistantMessage;
}

function isToolRunning(block: ToolCallBlock): boolean {
  const result = toolResults.value.get(block.id);
  return !result || result.pending;
}

const runningToolNames = computed(() => {
  const last = visibleMessages.value.at(-1);
  if (!(last?.message instanceof AssistantMessage)) return [];
  const steps = last.steps?.length ? last.steps : [last.message];
  const names = new Set<string>();
  for (const step of steps) {
    for (const block of step.content) {
      if (block instanceof ToolCallBlock && isToolRunning(block)) {
        names.add(block.name);
      }
    }
  }
  return [...names];
});

const hasRunningTool = computed(() => runningToolNames.value.length > 0);

function formatToolList(names: readonly string[]): string {
  const shown = names.slice(0, 3);
  const rest = names.length - shown.length;
  const items = rest > 0 ? [...shown, `${rest} more`] : shown;
  if (items.length === 1) return items[0]!;
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const workingLabel = computed(() => {
  if (props.statusStep) return props.statusStep;
  const last = visibleMessages.value.at(-1);
  if (last?.message instanceof AssistantMessage) {
    const lastBlock = last.message.content.at(-1);
    if (lastBlock instanceof ThinkingBlock) return "Thinking…";
    if (runningToolNames.value.length > 0) {
      return `Calling ${formatToolList(runningToolNames.value)}…`;
    }
    if (lastBlock instanceof TextBlock && lastBlock.text.length > 0) return "Writing response…";
  }
  return "Working…";
});

const workingActivityKey = computed(() => {
  const tail = messages.value.at(-1);
  let tailSignature = "";
  if (tail instanceof AssistantMessage) {
    tailSignature = tail.content
      .map((block) => {
        if (block instanceof TextBlock) return `t:${block.text.length}`;
        if (block instanceof ThinkingBlock) return `k:${block.thinking.length}`;
        if (block instanceof ToolCallBlock) return `c:${block.id}:${block.arguments.length}`;
        return "o";
      })
      .join(",");
  } else if (tail instanceof ToolResultMessage) {
    tailSignature = `r:${tail.toolCallId}:${tail.pending}`;
  }
  return `${messages.value.length}|${tailSignature}|${props.statusStep ?? ""}`;
});
watch(
  groupedMessages,
  (current, previous) => {
    if (follow.value || !previous.length) return;
    const previousLastId = previous.at(-1)?.id;
    const previousLastIndex = current.findIndex((entry) => entry.id === previousLastId);
    if (previousLastIndex >= 0) {
      visibleCount.value += current.length - previousLastIndex - 1;
    }
  },
  { flush: "sync" },
);
const hasOlderMessages = computed(
  () =>
    groupedMessages.value.length > visibleCount.value || (transcriptRef.value?.hasMoreMessages() ?? false),
);

let syncRaf: number | undefined;
let pendingScrollToBottom = false;
let previousScrollTop = 0;
let previousViewportWidth = 0;
let previousViewportHeight = 0;

function setTranscriptScrollTop(viewport: HTMLElement, top: number) {
  viewport.scrollTop = top;
  previousScrollTop = viewport.scrollTop;
  previousViewportWidth = viewport.clientWidth;
  previousViewportHeight = viewport.clientHeight;
}

function hasTranscriptSelection(viewport: HTMLElement) {
  const selection = document.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.containsNode(viewport, true));
}

let activeTurnRaf: number | undefined;

function cancelViewportSync() {
  if (syncRaf !== undefined && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(syncRaf);
  }
  syncRaf = undefined;
  if (activeTurnRaf !== undefined && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(activeTurnRaf);
  }
  activeTurnRaf = undefined;
  pendingScrollToBottom = false;
}

function updateActiveTurn(viewport: HTMLElement) {
  const transcript = transcriptRef.value;
  if (!transcript) return;
  const rows = viewport.querySelectorAll<HTMLElement>(".chat-row.user[data-message-id]");
  if (!rows.length) {
    transcript.activeTurnId.value = undefined;
    return;
  }
  const threshold = viewport.getBoundingClientRect().top + 80;
  let lo = 0;
  let hi = rows.length - 1;
  let match = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]!.getBoundingClientRect().top <= threshold) {
      match = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  transcript.activeTurnId.value = rows[match]!.dataset.messageId as MessageId | undefined;
}

function scheduleActiveTurnUpdate(viewport: HTMLElement) {
  if (typeof requestAnimationFrame !== "function") {
    updateActiveTurn(viewport);
    return;
  }
  if (activeTurnRaf !== undefined) return;
  activeTurnRaf = requestAnimationFrame(() => {
    activeTurnRaf = undefined;
    if (transcriptEl.value === viewport) {
      updateActiveTurn(viewport);
    }
  });
}

let activeFill: symbol | undefined;

function canFillViewport(viewport: HTMLElement) {
  return (
    viewport.clientHeight > 0 &&
    viewport.scrollHeight <= viewport.clientHeight &&
    hasOlderMessages.value &&
    !loadingOlder.value &&
    !jumping.value
  );
}

async function fillViewport(viewport: HTMLElement) {
  if (activeFill !== undefined) return;
  const transcript = transcriptRef.value;
  if (!transcript) return;
  const token = Symbol();
  activeFill = token;
  let stalled = 0;
  try {
    while (
      activeFill === token &&
      transcriptRef.value === transcript &&
      transcriptEl.value === viewport &&
      canFillViewport(viewport)
    ) {
      const prevVisible = visibleCount.value;
      const prevMessages = messages.value.length;
      const prevOldest = messages.value[0]?.id;
      const loaded = await loadOlderMessages(true);
      if (!loaded) break;
      if (
        visibleCount.value === prevVisible &&
        messages.value.length === prevMessages &&
        messages.value[0]?.id === prevOldest &&
        hasOlderMessages.value
      ) {
        if (++stalled >= 2) break;
      } else {
        stalled = 0;
      }
      await nextTick();
    }
  } finally {
    if (activeFill === token) activeFill = undefined;
  }
}

function flushViewportSync(viewport: HTMLElement) {
  if (transcriptEl.value !== viewport) return;
  const overflow = viewport.scrollHeight > viewport.clientHeight;
  if (hasTranscriptOverflow.value !== overflow) {
    hasTranscriptOverflow.value = overflow;
    void nextTick(() => scheduleViewportSync(true));
  }
  if (!overflow) {
    showJumpPill.value = false;
    updateActiveTurn(viewport);
    if (canFillViewport(viewport)) void fillViewport(viewport);
    return;
  }
  if (pendingScrollToBottom && follow.value && !loadingOlder.value) {
    setTranscriptScrollTop(viewport, viewport.scrollHeight);
    showJumpPill.value = false;
    updateActiveTurn(viewport);
    return;
  }
  if (follow.value) {
    showJumpPill.value = false;
  } else {
    updateJumpPill(viewport);
  }
  updateActiveTurn(viewport);
}

function scheduleViewportSync(scrollToBottomOnOverflow: boolean) {
  const viewport = transcriptEl.value;
  if (!viewport) return;
  pendingScrollToBottom ||= scrollToBottomOnOverflow;
  if (typeof requestAnimationFrame !== "function") {
    flushViewportSync(viewport);
    pendingScrollToBottom = false;
    return;
  }
  if (syncRaf !== undefined) return;
  syncRaf = requestAnimationFrame(() => {
    syncRaf = undefined;
    flushViewportSync(viewport);
    pendingScrollToBottom = false;
  });
}

watch(
  [transcriptEl, messageFlowEl],
  ([viewport, content], _previous, onCleanup) => {
    if (!viewport || !content) return;
    const measure = () => scheduleViewportSync(true);
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    scheduleViewportSync(false);
    const onSelectionChange = () => {
      if (hasTranscriptSelection(viewport)) follow.value = false;
    };
    document.addEventListener("selectionchange", onSelectionChange);
    onCleanup(() => {
      observer.disconnect();
      cancelViewportSync();
      document.removeEventListener("selectionchange", onSelectionChange);
    });
  },
  { flush: "post" },
);

watch(
  [transcriptEl, olderSentinelEl],
  ([viewport, sentinel], _previous, onCleanup) => {
    if (!viewport || !sentinel || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (follow.value || !hasOlderMessages.value || loadingOlder.value || activeFill !== undefined) {
          return;
        }
        void loadOlderMessages();
      },
      { root: viewport, rootMargin: "120px 0px 0px 0px" },
    );
    observer.observe(sentinel);
    onCleanup(() => observer.disconnect());
  },
  { flush: "post" },
);

async function loadOlderMessages(preserveFollow = false) {
  const transcriptService = transcriptRef.value;
  if (!transcriptService || loadingOlder.value || !hasOlderMessages.value) return;
  const el = transcriptEl.value;
  if (!preserveFollow) follow.value = false;
  const request = Symbol();
  olderRequest.value = request;
  const isCurrent = () => olderRequest.value === request && transcriptRef.value === transcriptService;
  let prevScrollHeight = el?.scrollHeight ?? 0;
  let prevScrollTop = el?.scrollTop ?? 0;
  const stopSnapshot = watch(
    groupedMessages,
    () => {
      prevScrollHeight = el?.scrollHeight ?? 0;
      prevScrollTop = el?.scrollTop ?? 0;
    },
    { flush: "sync" },
  );
  try {
    if (groupedMessages.value.length > visibleCount.value) {
      visibleCount.value = Math.min(groupedMessages.value.length, visibleCount.value + PAGE_SIZE);
    } else {
      const added = await transcriptService.loadOlder();
      if (!isCurrent()) return;
      if (added > 0) visibleCount.value += added;
    }
    if (el) {
      await nextTick();
      if (isCurrent() && transcriptEl.value === el) {
        setTranscriptScrollTop(
          el,
          follow.value ? el.scrollHeight : prevScrollTop + (el.scrollHeight - prevScrollHeight),
        );
      }
    }
    return true;
  } catch {
    if (isCurrent()) notifications.error("Earlier messages could not be loaded");
    return false;
  } finally {
    stopSnapshot();
    if (olderRequest.value === request) olderRequest.value = undefined;
    if (follow.value) scheduleViewportSync(true);
  }
}

function distanceToLatest(el: HTMLElement) {
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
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
    setTranscriptScrollTop(viewport, viewport.scrollTop + control.getBoundingClientRect().top - top);
    updateJumpPill(viewport);
  }
}

function onTranscriptKeydown(event: KeyboardEvent) {
  if (
    event.key === "End" && event.target === transcriptEl.value && !event.defaultPrevented &&
    !event.isComposing && event.keyCode !== 229 &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  ) {
    event.preventDefault();
    scrollToBottom();
    return;
  }
  if (
    !event.defaultPrevented && event.target === transcriptEl.value &&
    ["ArrowUp", "PageUp", "Home"].includes(event.key)
  ) follow.value = false;
  if (event.key === "Enter" || event.key === " ") void onTranscriptDisclosure(event);
}

function onTranscriptWheel(event: WheelEvent) {
  if (event.defaultPrevented || event.deltaY >= 0) return;
  for (
    let element = event.target instanceof Element ? event.target : null;
    element && element !== transcriptEl.value;
    element = element.parentElement
  ) {
    if (
      element.scrollTop > 0 && element.scrollHeight > element.clientHeight &&
      /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)
    ) return;
  }
  follow.value = false;
}

function onTranscriptScroll(event: Event) {
  const el = event.target as HTMLElement | null;
  if (!el) return;
  const movedUp = el.scrollTop < previousScrollTop;
  const movedDown = el.scrollTop > previousScrollTop;
  const viewportResized = previousViewportWidth !== el.clientWidth ||
    previousViewportHeight !== el.clientHeight;
  previousScrollTop = el.scrollTop;
  previousViewportWidth = el.clientWidth;
  previousViewportHeight = el.clientHeight;
  if (viewportResized) {
    if (follow.value) scheduleViewportSync(true);
  } else if (
    el.scrollHeight - el.scrollTop - el.clientHeight < 1 && !hasTranscriptSelection(el)
  ) {
    if (movedDown) follow.value = true;
  } else if (movedUp) follow.value = false;
  updateJumpPill(el);
  scheduleActiveTurnUpdate(el);
  if (!follow.value && el.scrollTop < 120 && hasOlderMessages.value) {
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
    setTranscriptScrollTop(transcriptEl.value, transcriptEl.value.scrollHeight);
    if (focusViewport) transcriptEl.value.focus({ preventScroll: true });
  }
}

watch(
  () => transcriptRef.value,
  (transcript) => {
    void transcript?.loadHistory();
    activeFill = undefined;
    olderRequest.value = undefined;
    visibleCount.value = PAGE_SIZE;
    previousScrollTop = 0;
    follow.value = true;
    showJumpPill.value = false;
  },
  { immediate: true },
);

watch(
  () => [transcriptRef.value, transcriptRef.value?.jumpRequest.value] as const,
  ([transcript, request]) => {
    if (!transcript || !request) return;
    if (transcript.jumpRequest.value === request) {
      transcript.jumpRequest.value = undefined;
    }
    void jumpToTurn(request.id);
  },
  { immediate: true },
);

watch(
  hasOlderMessages,
  (has) => {
    if (has) scheduleViewportSync(false);
  },
  { flush: "post" },
);

onBeforeUnmount(() => {
  activeFill = undefined;
  olderRequest.value = undefined;
  cancelViewportSync();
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
    ];
  },
  () => {
    if (!follow.value || loadingOlder.value) return;
    scheduleViewportSync(true);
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
      :class="{ 'has-overflow': hasTranscriptOverflow, 'following-latest': follow }"
      role="region"
      aria-label="Messages"
      tabindex="0"
      @scroll="onTranscriptScroll"
      @load.capture="scheduleViewportSync(true)"
      @pointerdown.capture="emit('remember-menu-focus', $event)"
      @click="onTranscriptDisclosure"
      @wheel.passive="onTranscriptWheel"
      @contextmenu="emit('message-contextmenu', undefined, $event)"
      @keydown="emit('message-contextmenu', undefined, $event); onTranscriptKeydown($event)"
    >
      <div ref="messageFlowEl" class="message-flow">
        <div
          v-if="hasOlderMessages"
          ref="olderSentinelEl"
          class="older-hint"
          role="status"
          aria-live="polite"
        >
          Loading earlier messages…
        </div>
        <article
          v-for="(entry, entryIndex) in visibleMessages"
          :key="entry.id"
          :data-message-id="entry.id"
          class="chat-row"
          tabindex="-1"
          @contextmenu="emit('message-contextmenu', entry.message, $event)"
          @keydown="emit('message-contextmenu', entry.message, $event)"
          :class="
            entry.message instanceof UserMessage
              ? 'user'
              : entry.message instanceof AssistantMessage
                ? 'assistant'
                : 'custom'
          "
        >
          <ChatMessageSlot :message="entry.message">
            <UserMessageView
              v-if="entry.message instanceof UserMessage"
              :message="entry.message"
              :session-id="sessionId"
            />
            <AssistantMessageView
              v-else-if="entry.message instanceof AssistantMessage"
              :message="entry.message"
              :steps="entry.steps"
              :tool-results="toolResults"
              :session-id="sessionId"
              :streaming="isEntryStreaming(entry, entryIndex)"
            />
            <NoticeMessageView
              v-else-if="entry.message instanceof NoticeMessage"
              :message="entry.message"
            />
          </ChatMessageSlot>
          <RunStopMessageView
            v-if="entry.message instanceof AssistantMessage && entry.message.meta.get(IncompleteField)"
            :error="entry.message.meta.get(IncompleteField)!"
          />
          <WorkingIndicator
            v-if="isRunning && !suppressWorking && entryIndex === visibleMessages.length - 1"
            :label="workingLabel"
            :activity-key="workingActivityKey"
            :show-dot="!hasRunningTool"
          />
        </article>
        <WorkingIndicator
          v-if="isRunning && !suppressWorking && visibleMessages.length === 0"
          :label="workingLabel"
          :activity-key="workingActivityKey"
          :show-dot="!hasRunningTool"
        />
        <ChatTranscriptTailSlot :session-id="sessionId" />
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

/* Keep the followed Markdown at its real height while retaining offscreen history layout skipping. */
.transcript.following-latest :deep(.chat-row:nth-last-child(1 of :has(.markdown)) .markstream-vue) {
  content-visibility: visible;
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

.older-hint {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 30px;
  line-height: 16px;
  font-size: 11px;
  color: var(--muted);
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
