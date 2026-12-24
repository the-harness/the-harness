import { Scope } from "@harness/di";
import { AssistantMessage, TextBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { AssistantMessageView } from "@harness/chat-transcript/ui";
import { provideScope } from "@harness/ui-di";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { createApp, h, nextTick, onScopeDispose, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const makeResponse = (text: string) => AssistantMessage.create({
  id: "response-copy-owner", provider: "fixture", model: "fixture", content: [TextBlock.create({ text })],
});
const message = shallowRef<AssistantMessage>();
const pending: Array<PromiseWithResolvers<void> & { text: string }> = [];

export async function mountResponseCopy(): Promise<void> {
  const scope = Scope.createRoot();
  scope.provideAll([
    WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
    UiStorageService, UiTabsService, UiThemeService, ...workbenchServices, UiNotificationService, MarkdownHighlighterService,
  ]);
  await scope.ready();
  scope.get(UiThemeService).preference.value = "dark";
  document.documentElement.dataset.theme = "dark";
  pending.length = 0;
  message.value = makeResponse("Original response");
  Object.defineProperty(navigator.clipboard, "writeText", {
    configurable: true,
    value(text: string) {
      const write = Promise.withResolvers<void>();
      pending.push({ text, ...write });
      return write.promise;
    },
  });
  createApp({ setup() {
    provideScope(scope);
    onScopeDispose(() => scope.dispose());
    return () => h("main", { style: "padding:24px;width:720px;max-width:100%;box-sizing:border-box" }, [
      h("h2", { style: "font-size:14px;color:var(--muted);margin-bottom:18px" }, "Assistant response"),
      message.value ? h("section", { class: "chat-row assistant" }, [h(AssistantMessageView, { message: message.value })]) : h("p", "Response removed"),
      h(NotificationCenter),
    ]);
  } }).mount("#app");
}

export function setResponse(text: string | null): void {
  message.value = text === null ? undefined : makeResponse(text);
}

export async function finishWrite(index: number, reject = false): Promise<string> {
  const write = pending[index]!;
  if (reject) write.reject(new Error("Clipboard request rejected"));
  else write.resolve();
  await write.promise.catch(() => {});
  await nextTick();
  return write.text;
}
