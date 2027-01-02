import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService, MarkdownView } from "@harness/ui-markdown";
import MarkdownCodeBlock from "../../../packages/ui-markdown/src/MarkdownCodeBlock.vue";
import RunStopMessageView from "../../../packages/chat-transcript/src/components/RunStopMessageView.vue";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { createApp, h, onScopeDispose } from "vue";
import "virtual:uno.css";
import "../src/style.css";

export function mountChatContent(kind: string, text: string): void {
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
      return () => h("main", { style: "padding:24px;width:360px;max-width:100%;box-sizing:border-box" }, [
        kind === "stop" ? h(RunStopMessageView, { message: { error: { $variants: ["stop-error"], message: text } } })
          : kind === "code" ? h("div", { class: "markdown" }, [h(MarkdownCodeBlock, { code: text, lang: "text" })])
          : h(MarkdownView, { text }),
        h("p", { id: "outside" }, "Outside the code block"),
      ]);
    },
  }).mount("#app");
}
