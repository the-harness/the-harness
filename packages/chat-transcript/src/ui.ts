import type { ChatRunId } from "@harness/chat-control/types";
import { UiChatControlService } from "@harness/chat-control/ui";
import { inject } from "@harness/di";
import {
  AssistantMessage,
  ContentBlock,
  mergeStreamChunk,
  Message,
  ToolCallBlock,
} from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { NestedToolCaller } from "@harness/tool-call";
import { computed, onScopeDispose, shallowReactive, shallowRef, watch, type ComputedRef } from "vue";
import "./chat.css";
import { ChatTranscriptRpcContract, ChatTranscriptStreamContract } from "./contract.ts";
import {
  ChatChunkEvent,
  ChatDurationField,
  ChatMessageEvent,
  ChatResetDraftEvent,
  ChatRunEndEvent,
  ChatStreamEvent,
  ChatToolEndEvent,
  ChatToolOutputEvent,
  ChatToolStartEvent,
  type ChatMessagesPage,
  type NestedToolCallEntry,
} from "./types.ts";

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
const emptyOutputs: ReadonlyMap<string, string> = new Map();
const emptyNestedTools: ReadonlyMap<string, readonly NestedToolCallEntry[]> = new Map();

export class LiveRun {
  readonly messages: Message[] = [];
  readonly outputs = new Map<string, string>();
  readonly nestedCalls = new Map<string, NestedToolCallEntry[]>();
  draft: AssistantMessage | undefined;

  apply(event: ChatStreamEvent): void {
    if (event instanceof ChatMessageEvent) {
      const message = event.message;
      if (message instanceof AssistantMessage && this.draft) {
        this.messages[this.messages.indexOf(this.draft)] = message;
        this.draft = undefined;
      } else {
        this.messages.push(message);
      }
    } else if (event instanceof ChatChunkEvent) {
      const next = mergeStreamChunk(this.draft, event.chunk);
      if (!next || next === this.draft) return;
      if (this.draft) this.messages[this.messages.indexOf(this.draft)] = next;
      else this.messages.push(next);
      this.draft = next;
    } else if (event instanceof ChatResetDraftEvent) {
      if (this.draft) {
        const idx = this.messages.indexOf(this.draft);
        if (idx !== -1) this.messages.splice(idx, 1);
        this.draft = undefined;
      }
    } else if (event instanceof ChatToolOutputEvent) {
      const output = (this.outputs.get(event.id) ?? "") + event.delta;
      this.outputs.set(event.id, output.slice(-MAX_LIVE_TOOL_OUTPUT_CHARS));
    } else if (event instanceof ChatToolStartEvent) {
      if (event.caller instanceof NestedToolCaller) {
        const list = this.nestedCalls.get(event.caller.parentCallId) ?? [];
        list.push({ call: ContentBlock.serialize(event.call) });
        this.nestedCalls.set(event.caller.parentCallId, list);
      }
    } else if (event instanceof ChatToolEndEvent) {
      if (event.caller instanceof NestedToolCaller) {
        const list = this.nestedCalls.get(event.caller.parentCallId);
        if (!list) return;
        const entryIdx = list.findIndex((entry) => {
          const call = ContentBlock.deserialize(entry.call as never);
          return call instanceof ToolCallBlock && call.id === event.result.toolCallId;
        });
        if (entryIdx >= 0) {
          list[entryIdx] = { call: list[entryIdx]!.call, result: Message.serialize(event.result) };
        }
      }
    }
  }
}

export class UiChatTranscriptService {
  readonly messages: ComputedRef<readonly Message[]>;
  readonly liveToolOutputs: ComputedRef<ReadonlyMap<string, string>>;
  readonly liveNestedTools: ComputedRef<ReadonlyMap<string, readonly NestedToolCallEntry[]>>;
  readonly isRunning: ComputedRef<boolean>;

  private readonly historyRpc = inject(RpcClientService).use(ChatTranscriptRpcContract);
  private readonly stream = inject(StreamClientService).use(ChatTranscriptStreamContract);
  private readonly chatControl = inject(UiChatControlService);
  private readonly history = shallowRef<readonly Message[]>([]);
  private readonly live = shallowRef<{ readonly run: LiveRun; readonly active: boolean }>();
  private follower: AbortController | undefined;
  private followRequest: Promise<void> | undefined;
  private initialized = false;
  private readonly pageState = shallowReactive({
    nextBefore: null as number | null,
    hasMore: false,
    loadingOlder: false,
    historyLoaded: false,
  });

  constructor() {
    this.messages = computed(() => {
      void this.loadHistory();
      const live = this.live.value;
      return live ? [...this.history.value, ...live.run.messages] : this.history.value;
    });
    this.liveToolOutputs = computed(() => this.live.value?.run.outputs ?? emptyOutputs);
    this.liveNestedTools = computed(() => this.live.value?.run.nestedCalls ?? emptyNestedTools);
    this.isRunning = computed(() => Boolean(this.live.value?.active));

    watch(
      () => this.chatControl.runId.value,
      (runId, previous) => {
        // A run can finish between idle snapshots while the status stream reconnects.
        if (this.initialized && (runId === null || runId !== previous)) {
          void this.follow(runId);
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

  loadHistory(): Promise<void> {
    if (!this.historyRpc || this.pageState.historyLoaded) return Promise.resolve();
    if (this.followRequest) return this.followRequest;
    this.initialized = true;
    return this.follow(this.chatControl.runId.value);
  }

  async loadOlder(): Promise<number> {
    if (!this.historyRpc) return 0;
    const state = this.pageState;
    if (state.loadingOlder || !state.hasMore || state.nextBefore === null) return 0;
    state.loadingOlder = true;
    try {
      const page = await this.historyRpc.loadMessages({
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

  // History before the run comes from the backend; the run itself is replayed from its first event.
  private follow(runId: ChatRunId | null): Promise<void> {
    this.follower?.abort();
    const controller = new AbortController();
    this.follower = controller;
    const { signal } = controller;
    const request: Promise<void> = (async () => {
      try {
        const page = await this.historyRpc.loadMessages({ limit: 30 });
        if (signal.aborted) return;
        this.mergeLatest(page);
        this.pageState.historyLoaded = true;
        if (!runId) {
          this.live.value = undefined;
          return;
        }
        const run = new LiveRun();
        this.live.value = { run, active: true };
        void this.followRun(run, signal);
      } catch {
        // The next status change or revisit resynchronizes from the backend.
      } finally {
        if (this.followRequest === request) this.followRequest = undefined;
      }
    })();
    this.followRequest = request;
    return request;
  }

  private async followRun(run: LiveRun, signal: AbortSignal): Promise<void> {
    if (!this.stream) return;
    try {
      for await (const rawEvent of this.stream.subscribe(undefined, signal)) {
        if (signal.aborted) return;
        const event = ChatStreamEvent.deserialize(rawEvent);
        if (event instanceof ChatRunEndEvent) {
          this.live.value = { run, active: false };
          continue;
        }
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
