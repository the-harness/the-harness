import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService, MarkdownView } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { createApp, h, onScopeDispose } from "vue";
import "virtual:uno.css";
import "../src/style.css";

export function mountMarkdownEngines(text: string): void {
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
      return () => h("main", { style: "padding:24px;max-width:720px" }, [h(MarkdownView, { text })]);
    },
  }).mount("#app");
}
