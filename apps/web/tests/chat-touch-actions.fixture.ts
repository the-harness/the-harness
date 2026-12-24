import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { AssistantMessage, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { AssistantMessageView, UserMessageView } from "@harness/chat-transcript/ui";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { createApp, h, onScopeDispose } from "vue";
import "virtual:uno.css";
import "../src/style.css";

export function mountTouchChat(): void {
  createApp({
    setup() {
      const scope = Scope.createRoot();
      scope.provideAll([
        WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
        UiStorageService, UiNotificationService, UiTabsService, UiThemeService, ...workbenchServices,
        MarkdownHighlighterService,
      ]);
      provideScope(scope);
      onScopeDispose(() => scope.dispose());
      const prompt = UserMessage.create({ content: [TextBlock.create({ text: "Review the package status." })] });
      const reply = AssistantMessage.create({ provider: "fixture", model: "fixture", content: [TextBlock.create({
        text: "| Package | Description | Updated |\n| --- | --- | --- |\n| ui-markdown | Conversation table presentation | December 8 |",
      })] });
      return () => h("div", { class: "transcript", style: "padding:18px" }, [
        h("article", { class: "chat-row user", style: "margin-bottom:36px" }, [h(UserMessageView, { message: prompt, onEdit: () => {} })]),
        h("article", { class: "chat-row assistant", style: "margin-bottom:36px" }, [h(AssistantMessageView, { message: reply, sessionId: brand<SessionId>("touch-fixture") })]),
        h("article", { class: "chat-row user" }, [h(UserMessageView, { message: prompt })]),
      ]);
    },
  }).mount("#app");
}
