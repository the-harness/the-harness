import { brand } from "@harness/brand";
import {
  ChatMessageSlot,
  ChatTranscript,
  ChatTranscriptTailSlot,
  UiChatTranscriptService,
} from "@harness/chat-transcript/ui";
import {
  CompactionNoticeMessage,
  CompactionNoticeView,
  CompactionTailView,
  UiCompactionNoticeService,
  type CompactionLiveStatus,
  type CompactionReason,
} from "@harness/compaction-notice/ui";
import { Scope } from "@harness/di";
import { AssistantMessage, Message, TextBlock, UserMessage, type MessageId } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { TransportClient } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { workbenchServices } from "./workbench.fixture.ts";
import { computed, createApp, h, onScopeDispose, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const sessionId = brand<SessionId>("compaction-fixture");
const messages = shallowRef<readonly Message[]>([]);
const liveStatus = shallowRef<CompactionLiveStatus | undefined>(undefined);

class FixtureTransport extends TransportClient {}

const transcriptStub = {
  messages,
  activeTurnId: shallowRef<MessageId | undefined>(undefined),
  jumpRequest: shallowRef(undefined),
  hasMoreMessages: () => false,
  async loadHistory() {},
  async loadOlder() {
    return 0;
  },
  async loadTurnOutline() {
    return [];
  },
  setActiveTurn() {},
  requestJumpToTurn() {},
} as unknown as UiChatTranscriptService;

const compactionUiStub = {
  visibleStatus: computed(() => liveStatus.value),
} as unknown as UiCompactionNoticeService;

export async function mountCompactionFixture() {
  messages.value = [
    UserMessage.create({
      id: brand<MessageId>("u-1"),
      content: [TextBlock.create({ text: "Summarize the transcript status." })],
    }),
    AssistantMessage.create({
      id: brand<MessageId>("a-1"),
      provider: "mock",
      model: "mock",
      content: [TextBlock.create({ text: "Completed the initial investigation." })],
    }),
  ];
  liveStatus.value = {
    state: "running",
    reason: "manual",
    startedAt: Date.now(),
  };

  const scope = Scope.createRoot();
  scope.provideAll([
    [TransportClient, FixtureTransport],
    RpcClientService,
    UiNotificationService,
    UiStorageService,
    UiTabsService,
    ...workbenchServices,
    MarkdownHighlighterService,
  ]);
  await scope.ready();
  scope.setup(() => {
    ChatMessageSlot.use(CompactionNoticeView);
    ChatTranscriptTailSlot.use(CompactionTailView);
  });

  createApp({
    setup() {
      const viewScope = Object.assign(Object.create(scope), {
        get: (token: unknown) => {
          if (token === UiChatTranscriptService) return transcriptStub;
          if (token === UiCompactionNoticeService) return compactionUiStub;
          return scope.get(token as never);
        },
        getOptional: (token: unknown) => {
          if (token === UiChatTranscriptService) return transcriptStub;
          if (token === UiCompactionNoticeService) return compactionUiStub;
          return scope.getOptional(token as never);
        },
      }) as Scope;
      provideScope(viewScope);
      onScopeDispose(() => scope.dispose());
      return () =>
        h(
          "main",
          {
            style:
              "height:100dvh;display:flex;flex-direction:column;max-width:860px;margin:0 auto;background:var(--bg);color:var(--fg)",
          },
          [h(ChatTranscript, { sessionId })],
        );
    },
  }).mount("#app");
}

export function finishCompaction(reason: CompactionReason = "manual") {
  liveStatus.value = undefined;
  messages.value = [
    ...messages.value,
    CompactionNoticeMessage.create({
      id: brand<MessageId>(`notice-${reason}`),
      reason,
      summary: "## Summary\n- Audited `packages/chat-transcript`\n- Verified low-key disclosure row",
      tokensBefore: 148_200,
      tokensAfter: 14_300,
      durationMs: 3_200,
    }),
  ];
}

export function failCompaction(message: string) {
  liveStatus.value = {
    state: "failed",
    reason: "threshold",
    message,
  };
}
