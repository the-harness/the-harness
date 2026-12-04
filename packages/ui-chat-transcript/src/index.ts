import "./chat.css";
import { ChatRpcContract, ChatStateSyncContract, ChatStreamContract } from "@harness/chat-session/contract";
import type { ChatMessagesPage, ChatRunState, ChatStreamEvent } from "@harness/chat-session/types";
import { inject } from "@harness/di";
import { AssistantMessage, mergeStreamChunk, Message } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { computed, onScopeDispose, shallowReactive, shallowRef, watch, type ComputedRef } from "vue";

export { ChatBlockSlot, ChatMessageSlot, ChatToolCallSlot, ChatTurnActionsSlot } from "./slots.ts";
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
export { default as RunStopMessageView } from "./components/RunStopMessageView.vue";
export { default as UserMessageView } from "./components/UserMessageView.vue";
export { default as ActivityRun } from "./components/ActivityRun.vue";
export { default as ThinkingBlock } from "./components/ThinkingBlock.vue";
export { readFileAsBase64, useImageSrc } from "./imageSrc.ts";
export {
  ChatDurationField,
  ChatTimestampField,
  type ActivityItem,
  type ToolCallItem,
  type ToolDiffLine,
} from "./types.ts";

const MAX_LIVE_TOOL_OUTPUT_CHARS = 50 * 1024;
const idleRun: ChatRunState = { runId: null, before: 0, notice: "" };
const emptyOutputs: ReadonlyMap<string, string> = new Map();

// The messages of the active run as its events replay; the step in progress is `draft`.
export class LiveRun {
  readonly messages: Message[] = [];
  readonly outputs = new Map<string, string>();
  draft: AssistantMessage | undefined;

  apply(event: ChatStreamEvent): void {
    if (event.type === "message") {
      const message = Message.deserialize(event.message);
      if (message instanceof AssistantMessage && this.draft) {
        this.messages[this.messages.indexOf(this.draft)] = message;
        this.draft = undefined;
      } else {
        this.messages.push(message);
      }
    } else if (event.type === "chunk") {
      const next = mergeStreamChunk(this.draft, event.chunk)!;
      if (this.draft) this.messages[this.messages.indexOf(this.draft)] = next;
      else this.messages.push(next);
      this.draft = next;
    } else if (event.type === "tool_output") {
      const output = (this.outputs.get(event.id) ?? "") + event.delta;
      this.outputs.set(event.id, output.slice(-MAX_LIVE_TOOL_OUTPUT_CHARS));
    }
  }
}

export class UiChatTranscriptService {
  readonly messages: ComputedRef<readonly Message[]>;
  readonly liveToolOutputs: ComputedRef<ReadonlyMap<string, string>>;
  readonly isRunning: ComputedRef<boolean>;

  private readonly chatRpc = inject(RpcClientService).use(ChatRpcContract);
  private readonly chatStream = inject(StreamClientService).use(ChatStreamContract);
  private readonly chatStateSync = inject(StateSyncClientService).use(ChatStateSyncContract);
  private readonly history = shallowRef<readonly Message[]>([]);
  private readonly live = shallowRef<{ readonly run: LiveRun; readonly active: boolean }>();
  private follower: AbortController | undefined;
  private readonly pageState = shallowReactive({
    nextBefore: null as number | null,
    hasMore: false,
    loadingOlder: false,
    initialized: false,
  });

  constructor() {
    this.messages = computed(() => {
      this.ensureLoaded();
      const live = this.live.value;
      return live ? [...this.history.value, ...live.run.messages] : this.history.value;
    });
    this.liveToolOutputs = computed(() => this.live.value?.run.outputs ?? emptyOutputs);
    this.isRunning = computed(() => Boolean(this.live.value?.active));

    watch(
      () => (this.pageState.initialized ? (this.chatStateSync.status.value ?? idleRun) : undefined),
      (status, previous) => {
        // A run can finish between idle snapshots while the status stream reconnects.
        if (status && (status.runId === null || status.runId !== previous?.runId)) {
          void this.follow(status);
        }
      },
    );

    onScopeDispose(() => {
      this.follower?.abort();
    });
  }

  isStreaming(message: Message): boolean {
    const live = this.live.value;
    return Boolean(live?.active && live.run.draft === message);
  }

  isActiveMessage(message: Message): boolean {
    const live = this.live.value;
    return Boolean(live?.active && live.run.messages.includes(message));
  }

  hasMoreMessages(): boolean {
    return this.pageState.hasMore;
  }

  async loadOlder(): Promise<number> {
    if (!this.chatRpc) return 0;
    const state = this.pageState;
    if (state.loadingOlder || !state.hasMore || state.nextBefore === null) return 0;
    state.loadingOlder = true;
    try {
      const page = await this.chatRpc.loadMessages({
        before: state.nextBefore,
        limit: 30,
      });
      state.nextBefore = page.nextBefore;
      state.hasMore = page.hasMore;
      const existing = new Set(this.history.value.map((item) => item.id));
      const prepended = deserialize(page).filter((item) => !existing.has(item.id));
      if (prepended.length > 0) {
        this.history.value = [...prepended, ...this.history.value];
      }
      return prepended.length;
    } finally {
      state.loadingOlder = false;
    }
  }

  private ensureLoaded(): void {
    if (!this.chatRpc || this.pageState.initialized) return;
    this.pageState.initialized = true;
  }

  // History before the run comes from the backend; the run itself is replayed from its first event.
  private async follow({ runId, before }: ChatRunState): Promise<void> {
    this.follower?.abort();
    const controller = new AbortController();
    this.follower = controller;
    const { signal } = controller;
    try {
      const page = await this.chatRpc.loadMessages(runId ? { before, limit: 30 } : { limit: 30 });
      if (signal.aborted) return;
      this.mergeLatest(page);
      if (!runId) {
        this.live.value = undefined;
        return;
      }
      const run = new LiveRun();
      this.live.value = { run, active: true };
      for await (const event of this.chatStream.attachStream(undefined, signal)) {
        if (signal.aborted) return;
        run.apply(event);
        this.live.value = { run, active: true };
      }
      if (!signal.aborted) this.live.value = { run, active: false };
    } catch {
      // The next status change resynchronizes from the backend.
    }
  }

  private mergeLatest(page: ChatMessagesPage): void {
    const incoming = deserialize(page);
    const current = this.history.value;
    const start = incoming.length > 0 ? current.findIndex(({ id }) => id === incoming[0]!.id) : -1;
    if (start !== -1) {
      this.history.value = [...current.slice(0, start), ...incoming];
      return;
    }
    this.history.value = incoming;
    this.pageState.nextBefore = page.nextBefore;
    this.pageState.hasMore = page.hasMore;
  }
}

function deserialize(page: ChatMessagesPage): Message[] {
  return page.messages.flatMap((raw) => {
    try {
      return [Message.deserialize(raw)];
    } catch {
      return [];
    }
  });
}
