import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { MarkdownCodeBlock, MarkdownHighlighterService, MarkdownView } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { createApp, h, onScopeDispose, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

let content = ref("");
let active = ref(false);
let code = ref(false);
let highlighter: MarkdownHighlighterService;

export async function mountMarkdownAudit(options: { text: string; streaming?: boolean; code?: boolean; width?: number }): Promise<void> {
  const scope = Scope.createRoot();
  scope.provideAll([
    WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService,
    UiStorageService, UiNotificationService, UiTabsService, UiThemeService, ...workbenchServices,
    MarkdownHighlighterService,
  ]);
  await scope.ready();
  scope.get(UiThemeService).preference.value = "dark";
  document.documentElement.dataset.theme = "dark";
  highlighter = scope.get(MarkdownHighlighterService);
  highlighter.codeBlockWordWrap.value = true;
  highlighter.codeBlockLineNumbers.value = true;
  content = ref(options.text);
  active = ref(options.streaming ?? false);
  code = ref(options.code ?? false);
  createApp({ setup() {
    provideScope(scope);
    onScopeDispose(() => scope.dispose());
    return () => h("main", { style: `padding:24px;width:${options.width ?? 720}px;max-width:100%;height:100vh;overflow:auto;box-sizing:border-box` }, [
      h("h2", { style: "font-size:14px;margin:0 0 18px;color:var(--muted)" }, "Assistant response"),
      code.value ? h("div", { class: "markdown" }, [h(MarkdownCodeBlock, { code: content.value, lang: "ts", complete: !active.value })])
        : h(MarkdownView, { text: content.value, streaming: active.value }),
    ]);
  } }).mount("#app");
}

export function updateMarkdownAudit(text: string, streaming = false): void {
  content.value = text;
  active.value = streaming;
}

export async function loadHighlighting(): Promise<void> {
  await highlighter.load();
}

export function wrapAuditCode(wrap: boolean): void {
  highlighter.codeBlockWordWrap.value = wrap;
}
