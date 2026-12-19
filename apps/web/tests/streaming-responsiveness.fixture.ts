import { brand } from "@harness/brand";
import { UiChatControlService } from "@harness/chat-control/ui";
import { ChatTranscriptEvent, ChatTranscriptUpdate } from "@harness/chat-transcript/types";
import { ChatTranscript, UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { Scope } from "@harness/di";
import { AssistantMessage, TextBlock, type MessageId } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { createApp, h, onScopeDispose, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const paragraphs: string[] = [];
for (let p = 1; p <= 24; p++) {
  paragraphs.push(
    `## Section ${p}: Congestion Control ${p}\n\n` +
      `Phase ${p} adjusts \`cwnd\` and \`ssthresh\` using RTT and ECN signals across links.\n\n` +
      `- **Window ${p}.1**: Exponential slow start then additive increase.\n` +
      `- **Loss ${p}.2**: Fast retransmit on three duplicate ACKs.\n\n`,
  );
}
const fullText = paragraphs.join("");
const chunks = fullText.match(/.{1,4}/gs) ?? [];

export async function mountStreamingFixture(): Promise<{ chunkCount: number }> {
  const runId = ref<string | null>("run-1");
  const isRunning = ref(true);

  class BurstTransport extends TransportClient {
    async call(route: string): Promise<string> {
      if (route === "rpc:chatTranscript.loadMessages") {
        return JSON.stringify({ startIndex: 0, entries: [], nextBefore: null, hasMore: false });
      }
      return JSON.stringify(null);
    }

    async *stream(route: string, options?: { signal?: AbortSignal }): AsyncIterable<string> {
      if (route !== "stream:chatTranscript.subscribe") return;
      const id = brand<MessageId>("streamed-reply");
      let text = "";
      for (let i = 0; i < chunks.length; i++) {
        if (options?.signal?.aborted) return;
        text += chunks[i]!;
        const message = AssistantMessage.create({
          id,
          provider: "fixture",
          model: "fixture",
          content: [TextBlock.create({ text })],
        });
        yield JSON.stringify(
          ChatTranscriptEvent.serialize(
            ChatTranscriptUpdate.create({
              startIndex: 0,
              messages: [{ index: 0, message }],
            }),
          ),
        );
        if (i % 8 === 7) {
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      }
      isRunning.value = false;
    }
  }

  const scope = Scope.createRoot();
  scope.provideAll([
    [TransportClient, BurstTransport],
    RpcClientService,
    StreamClientService,
    UiNotificationService,
    UiStorageService,
    UiTabsService,
    UiThemeService,
    ...workbenchServices,
    MarkdownHighlighterService,
  ]);
  await scope.ready();

  const sessionScope = scope.createChild({ id: "session:perf" });
  class StubChatControl {
    readonly isRunning = isRunning;
    readonly notice = ref("");
    abort() {
      isRunning.value = false;
    }
  }
  Object.setPrototypeOf(StubChatControl.prototype, UiChatControlService.prototype);
  Object.setPrototypeOf(StubChatControl, UiChatControlService);
  sessionScope.provide(UiChatControlService, StubChatControl as never);
  sessionScope.provide(UiChatTranscriptService);
  await sessionScope.ready();

  createApp({
    setup() {
      provideScope(sessionScope);
      onScopeDispose(() => {
        sessionScope.dispose();
        scope.dispose();
      });
      return () =>
        h("main", { style: "height:100dvh;display:flex;flex-direction:column" }, [
          h(ChatTranscript, { sessionId: brand<SessionId>("perf"), isRunning: isRunning.value }),
        ]);
    },
  }).mount("#app");

  return { chunkCount: chunks.length };
}
