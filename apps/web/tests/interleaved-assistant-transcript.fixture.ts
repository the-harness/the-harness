import { brand } from "@harness/brand";
import { UiChatControlService } from "@harness/chat-control/ui";
import {
  ChatTranscriptEvent,
  ChatTranscriptUpdate,
  type ChatTranscriptEventEntry,
} from "@harness/chat-transcript/types";
import { ChatTranscript, UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { Scope } from "@harness/di";
import {
  AssistantMessage,
  Message,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  type MessageId,
  type ToolCallId,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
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

interface StageController {
  advance(stage: "step1-tool" | "step2-and-final"): void;
}

declare global {
  interface Window {
    __interleavedFixture?: StageController;
  }
}

export async function mountInterleavedTranscriptFixture(): Promise<void> {
  const runId = ref<string | null>("run-interleaved");
  const isRunning = ref(true);

  const stageResolvers = new Map<string, () => void>();
  const waitStage = (name: string) =>
    new Promise<void>((resolve) => {
      stageResolvers.set(name, resolve);
    });

  window.__interleavedFixture = {
    advance(stage) {
      stageResolvers.get(stage)?.();
      stageResolvers.delete(stage);
    },
  };

  const userMsg = UserMessage.create({
    content: [TextBlock.create({ text: "Run interleaved steps" })],
  });
  const call1Id = brand<ToolCallId>("call-1");
  const call2Id = brand<ToolCallId>("call-2");

  class StagedTransport extends TransportClient {
    async call(route: string): Promise<string> {
      if (route === "rpc:chatTranscript.loadMessages") {
        return JSON.stringify({
          startIndex: 0,
          entries: [{ index: 0, message: Message.serialize(userMsg) }],
          nextBefore: null,
          hasMore: false,
        });
      }
      return JSON.stringify(null);
    }

    async *stream(route: string): AsyncIterable<string> {
      if (route !== "stream:chatTranscript.subscribe") return;
      const emit = (startIndex: number, messages: ChatTranscriptEventEntry[]) =>
        JSON.stringify(
          ChatTranscriptEvent.serialize(
            ChatTranscriptUpdate.create({ startIndex, messages }),
          ),
        );
      const step1Id = brand<MessageId>("interleaved-step-1");

      // Stage 1: streaming thinking only
      yield emit(1, [{
        index: 1,
        message: AssistantMessage.create({
          id: step1Id,
          provider: "fixture",
          model: "fixture",
          content: [ThinkingBlock.create({ thinking: "Planning step 1" })],
        }),
      }]);

      await waitStage("step1-tool");

      // Stage 2: STEP_1_TEXT + running tool call with live output
      yield emit(1, [
        {
          index: 1,
          message: ToolResultMessage.create({
            id: brand<MessageId>("interleaved-live-output"),
            toolCallId: call1Id,
            toolName: "bash",
            content: [TextBlock.create({ text: "LIVE_OUTPUT_A\n" })],
            pending: true,
          }),
        },
        {
          index: 2,
          message: AssistantMessage.create({
            id: step1Id,
            provider: "fixture",
            model: "fixture",
            content: [
              ThinkingBlock.create({ thinking: "Planning step 1" }),
              TextBlock.create({ text: "STEP_1_TEXT inspecting fileA." }),
              ToolCallBlock.create({
                id: call1Id,
                name: "bash",
                arguments: JSON.stringify({ command: "cat fileA.txt" }),
              }),
            ],
          }),
        },
      ]);

      await waitStage("step2-and-final");

      // Finalize step 1 + tool result 1
      const step1 = AssistantMessage.create({
        id: step1Id,
        provider: "fixture",
        model: "fixture",
        content: [
          ThinkingBlock.create({ thinking: "Planning step 1" }),
          TextBlock.create({ text: "STEP_1_TEXT inspecting fileA." }),
          ToolCallBlock.create({
            id: call1Id,
            name: "bash",
            arguments: JSON.stringify({ command: "cat fileA.txt" }),
          }),
        ],
      });
      const result1 = ToolResultMessage.create({
        toolCallId: call1Id,
        toolName: "bash",
        content: [TextBlock.create({ text: "LIVE_OUTPUT_A\nALPHA_111" })],
        isError: false,
      });

      // Step 2: STEP_2_TEXT + Read fileB
      const step2 = AssistantMessage.create({
        provider: "fixture",
        model: "fixture",
        content: [
          ThinkingBlock.create({ thinking: "Planning step 2" }),
          TextBlock.create({ text: "STEP_2_TEXT found ALPHA_111, now reading fileB." }),
          ToolCallBlock.create({
            id: call2Id,
            name: "read",
            arguments: JSON.stringify({ path: "fileB.txt" }),
          }),
        ],
      });
      const result2 = ToolResultMessage.create({
        toolCallId: call2Id,
        toolName: "read",
        content: [TextBlock.create({ text: "BETA_222" })],
        isError: false,
      });

      // Step 3: FINAL_SUMMARY
      const step3 = AssistantMessage.create({
        provider: "fixture",
        model: "fixture",
        content: [
          ThinkingBlock.create({ thinking: "Summarizing results" }),
          TextBlock.create({ text: "FINAL_SUMMARY ALPHA_111 and BETA_222." }),
        ],
      });
      yield emit(1, [
        { index: 1, message: step1 },
        { index: 2, message: result1 },
        { index: 3, message: step2 },
        { index: 4, message: result2 },
        { index: 5, message: step3 },
      ]);
      isRunning.value = false;
    }
  }

  const scope = Scope.createRoot();
  scope.provideAll([
    [TransportClient, StagedTransport],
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

  const sessionScope = scope.createChild({ id: "session:interleaved" });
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
          h(ChatTranscript, { sessionId: brand<SessionId>("interleaved"), isRunning: isRunning.value }),
        ]);
    },
  }).mount("#app");
}
