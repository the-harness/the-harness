import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService, MarkdownView } from "@harness/ui-markdown";
import { AssistantMessage, ImageBlock, TextBlock, ToolCallBlock, ToolResultMessage, UserMessage, type Message } from "@harness/llm";
import { ChatTranscript, ThinkingBlock, UserMessageView, type UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { createApp, h, onScopeDispose, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

export function mountChatContent(kind: string, text: string): void {
  createApp({
    setup() {
      const scope = Scope.createRoot();
      scope.provideAll([
        WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
        UiStorageService, UiNotificationService, UiTabsService, UiWorkbenchService,
        MarkdownHighlighterService,
      ]);
      provideScope(scope);
      onScopeDispose(() => scope.dispose());
      const messages = shallowRef<readonly Message[]>([
        UserMessage.create({ content: [TextBlock.create({ text: "Review source files for the release." })] }),
        ...Array.from({ length: 35 }, (_, index) => [
          AssistantMessage.create({ provider: "fixture", model: "fixture", content: [ToolCallBlock.create({ id: `read-${index}`, name: "Read", arguments: JSON.stringify({ path: `src/module-${index}.ts` }) })] }),
          ToolResultMessage.create({ toolCallId: `read-${index}`, content: [TextBlock.create({ text: `export const module${index} = true;` })] }),
        ]).flat(),
        AssistantMessage.create({ provider: "fixture", model: "fixture", content: [TextBlock.create({ text: "The release review is complete." })] }),
      ]);
      const more = shallowRef(true);
      const transcript = {
        messages, isRunning: shallowRef(false), liveToolOutputs: shallowRef(new Map()),
        isStreaming: () => false, isActiveMessage: () => false,
        hasMoreMessages: () => more.value,
        loadOlder: async () => {
          messages.value = [UserMessage.create({ content: [TextBlock.create({ text: "Earlier release requirements." })] }), ...messages.value];
          more.value = false;
          return 1;
        },
      } as unknown as UiChatTranscriptService;
      return () => h("main", { style: "padding:24px;width:360px;max-width:100%;box-sizing:border-box" }, [
        kind === "history" ? h("section", {style:"height:500px;display:flex;flex-direction:column"}, [h(ChatTranscript, { sessionId:"release-review", transcript })])
          : kind === "image-url" ? h(UserMessageView, { message: UserMessage.create({content:[TextBlock.create({text:"Please review this release diagram."}),ImageBlock.create({mimeType:"image/svg+xml",url:"/release-diagram.svg",filename:"release-diagram.svg"})]}) })
          : kind === "thinking" ? h(ThinkingBlock, { text: "I will review the package exports before checking release notes." })
          : h(MarkdownView, { text }),
        h("p", { id: "outside" }, "Outside the code block"),
      ]);
    },
  }).mount("#app");
}
