import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import {
  AssistantMessage,
  Message,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type MessageId,
  type ToolCallId,
} from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { ChatTranscript, UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { createApp, h, onScopeDispose, ref, shallowRef } from "vue";
import { workbenchServices } from "./workbench.fixture.ts";
import "virtual:uno.css";
import "../src/style.css";

function toolStep(id: string): [AssistantMessage, ToolResultMessage] {
  const callId = brand<ToolCallId>(`call-${id}`);
  return [
    AssistantMessage.create({
      id: brand<MessageId>(`a-${id}`),
      provider: "fixture",
      model: "fixture",
      content: [ToolCallBlock.create({ id: callId, name: "bash", arguments: '{"command":"ls"}' })],
    }),
    ToolResultMessage.create({
      id: brand<MessageId>(`r-${id}`),
      toolCallId: callId,
      content: [TextBlock.create({ text: "ok" })],
    }),
  ];
}

function prompt(id: string, text: string) {
  return UserMessage.create({ id: brand<MessageId>(id), content: [TextBlock.create({ text })] });
}

export function mountAutoload(mode: "folded-turn" | "remount-hmr") {
  const messages = shallowRef<readonly Message[]>([]);
  const hasMore = ref(true);
  const activeTurnId = shallowRef(undefined);
  let loadOlderCalls = 0;

  if (mode === "folded-turn") {
    messages.value = Array.from({ length: 15 }, (_, i) => toolStep(`tail-${i}`)).flat();
  } else {
    // Simulates HMR remount where > PAGE_SIZE (30) folded steps are already in memory.
    messages.value = [
      ...Array.from({ length: 25 }, (_, i) => prompt(`old-${i}`, `Earlier message ${i + 1}\nDetails for turn ${i + 1}.`)),
      ...Array.from({ length: 35 }, (_, i) => toolStep(`hmr-${i}`)).flat(),
    ];
    hasMore.value = false;
  }

  const service = {
    messages,
    activeTurnId,
    jumpRequest: shallowRef(undefined),
    hasMoreMessages: () => hasMore.value,
    async loadHistory() {},
    async loadOlder() {
      loadOlderCalls += 1;
      if (loadOlderCalls === 1) {
        const moreFolded = Array.from({ length: 15 }, (_, i) => toolStep(`p1-${i}`)).flat();
        messages.value = [...moreFolded, ...messages.value];
        return moreFolded.length;
      }
      if (loadOlderCalls === 2) {
        const prompts = Array.from({ length: 25 }, (_, i) =>
          prompt(`p2-${i}`, `Earlier request ${i + 1}\nLine two of request ${i + 1}.`),
        );
        messages.value = [...prompts, ...messages.value];
        return prompts.length;
      }
      hasMore.value = false;
      return 0;
    },
  } as unknown as UiChatTranscriptService;

  class LocalTransport extends TransportClient {}

  const scope = Scope.createRoot();
  const appPromise = scope.ready().then(() => {
    createApp({
      setup() {
        const viewScope = Object.assign(Object.create(scope), {
          get: (id: unknown) => (id === UiChatTranscriptService ? service : scope.get(id as never)),
          getOptional: (id: unknown) => (id === UiChatTranscriptService ? service : scope.getOptional(id as never)),
        }) as Scope;
        provideScope(viewScope);
        onScopeDispose(() => scope.dispose());
        return () =>
          h("main", { style: "height:100dvh;display:flex;flex-direction:column;max-width:900px;margin:auto" }, [
            h("header", { style: "padding:12px 18px;border-bottom:1px solid var(--border)" }, "Transcript autoload"),
            h(ChatTranscript, { sessionId: brand<SessionId>("autoload") }),
          ]);
      },
    }).mount("#app");
  });

  scope.provideAll([
    [TransportClient, LocalTransport],
    RpcClientService,
    UiNotificationService,
    UiStorageService,
    UiTabsService,
    UiThemeService,
    ...workbenchServices,
    MarkdownHighlighterService,
  ]);

  Object.assign(window, {
    autoloadStats: () => ({ loadOlderCalls, hasMore: hasMore.value }),
  });

  return appPromise;
}
