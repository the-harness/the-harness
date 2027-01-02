import { inject } from "@harness/di";
import { Message, type MessageId } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import {
  computed,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  type ComputedRef,
} from "reactivity";
import "./chat.css";
import { ChatTranscriptRpcContract, ChatTranscriptStreamContract } from "./contract.ts";
import { ChatTranscriptUpdate } from "./types.ts";

export {
  ChatBlockSlot,
  ChatInlineBlockSlot,
  ChatMessageSlot,
  ChatPromptActionsSlot,
  ChatToolCallSlot,
  ChatTranscriptTailSlot,
  ChatTurnActionsSlot,
} from "./slots.ts";
export {
  extractToolTarget,
  getMessageImages,
  getMessageText,
  groupTranscriptMessages,
  toToolCallItem,
  type TranscriptEntry,
} from "./transcript.ts";
export { default as AssistantMessageView } from "./components/AssistantMessageView.vue";
export { default as ChatTranscript } from "./components/ChatTranscript.vue";
export { default as NoticeMessageView } from "./components/NoticeMessageView.vue";
export { default as RunStopMessageView } from "./components/RunStopMessageView.vue";
export { default as UserMessageView } from "./components/UserMessageView.vue";
export { default as ActivityRun } from "./components/ActivityRun.vue";
export { default as ThinkingBlock } from "./components/ThinkingBlock.vue";
export { readFileAsBase64, useImageSrc } from "./imageSrc.ts";
export {
  ChatDurationField,
  ChatTimestampField,
  NoticeMessage,
  type NoticeSeverity,
  type ActivityItem,
  type ChatMessagesPage,
  type ToolCallItem,
  type ToolCallStatus,
  type ToolDiffLine,
} from "./types.ts";

const PAGE_SIZE = 30;
const RECONNECT_DELAY_MS = 1000;

// Mirrors the committed Context timeline: history pages and live updates are merged by timeline
// index, so the rendered sequence always equals the committed messages the server has sent.
export class UiChatTranscriptService {
  readonly messages: ComputedRef<readonly Message[]>;
  readonly activeTurnId = shallowRef<MessageId | undefined>(undefined);
  readonly jumpRequest = shallowRef<{ readonly id: MessageId } | undefined>(undefined);

  private readonly historyRpc = inject(RpcClientService).use(ChatTranscriptRpcContract);
  private readonly stream = inject(StreamClientService).use(ChatTranscriptStreamContract);
  private readonly lifetime = new AbortController();
  private readonly version = shallowRef(0);
  private readonly entries = new Map<number, Message>();
  private readonly pageState = shallowReactive({
    nextBefore: null as number | null,
    hasMore: false,
    loadingOlder: false,
  });
  private started = false;
  private awaitingSnapshot = false;

  constructor() {
    this.messages = computed(() => {
      this.version.value;
      return [...this.entries.entries()]
        .sort(([left], [right]) => left - right)
        .map(([, message]) => message);
    });
    onScopeDispose(() => {
      this.lifetime.abort();
    });
  }

  hasMoreMessages(): boolean {
    return this.pageState.hasMore;
  }

  loadHistory(): Promise<void> {
    if (!this.started) {
      this.started = true;
      void this.pump();
    }
    return Promise.resolve();
  }

  jumpToTurn(id: MessageId): void {
    this.jumpRequest.value = { id };
  }

  async loadOlder(): Promise<number> {
    const state = this.pageState;
    const before = state.nextBefore;
    if (state.loadingOlder || !state.hasMore || before === null) return 0;
    state.loadingOlder = true;
    try {
      const page = await this.historyRpc.loadMessages({ before, limit: PAGE_SIZE });
      let added = 0;
      for (const entry of page.entries) {
        if (this.entries.has(entry.index)) continue;
        this.entries.set(entry.index, Message.deserialize(entry.message));
        added += 1;
      }
      if (added > 0) this.version.value += 1;
      state.nextBefore = page.nextBefore;
      state.hasMore = page.hasMore;
      return added;
    } finally {
      state.loadingOlder = false;
    }
  }

  private async pump(): Promise<void> {
    while (!this.lifetime.signal.aborted) {
      this.awaitingSnapshot = true;
      try {
        for await (const raw of this.stream.subscribe(undefined, this.lifetime.signal)) {
          this.applyUpdate(ChatTranscriptUpdate.deserialize(raw));
        }
      } catch {
        // Reconnect; the next subscription opens with a snapshot of the committed tail.
      }
      if (this.lifetime.signal.aborted) return;
      await this.delay(RECONNECT_DELAY_MS);
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const done = (): void => {
        clearTimeout(timer);
        this.lifetime.signal.removeEventListener("abort", done);
        resolve();
      };
      timer = setTimeout(done, ms);
      this.lifetime.signal.addEventListener("abort", done, { once: true });
    });
  }

  private applyUpdate(update: ChatTranscriptUpdate): void {
    for (const key of [...this.entries.keys()]) {
      if (key >= update.startIndex) this.entries.delete(key);
    }
    for (const entry of update.messages) {
      this.entries.set(entry.index, entry.message);
    }
    // Only a subscription's first frame (the snapshot) moves the cursor for older history,
    // unless a rewind/truncation cuts below the loaded tail boundary.
    if (this.awaitingSnapshot) {
      this.awaitingSnapshot = false;
      const cursor = this.pageState.nextBefore;
      if (cursor === null || update.startIndex <= cursor) {
        this.pageState.nextBefore = update.startIndex;
        this.pageState.hasMore = update.hasMore ?? update.startIndex > 0;
      }
    } else if (
      this.pageState.nextBefore !== null &&
      update.startIndex < this.pageState.nextBefore
    ) {
      this.pageState.nextBefore = update.startIndex;
      this.pageState.hasMore = update.hasMore ?? update.startIndex > 0;
    }
    this.version.value += 1;
  }
}
