import { createApp, h, reactive, ref } from "vue";
import { scopeKey } from "@harness/ui-di";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { MarkdownHighlighterService } from "@harness/ui-markdown";
import { UiWebviewService, WebviewPanelView } from "@harness/ui-webview";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { createCommentMenu } from "../../../packages/vscode-ext-host/src/menus.ts";
import ExtensionCommentsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionCommentsPanel.vue";
import ExtensionWelcomeView from "../../../packages/vscode-ext-host/src/components/ExtensionWelcomeView.vue";
import "../src/style.css";
import "virtual:uno.css";

const scenario = new URLSearchParams(location.search).get("scenario");
const thread = { key: "review", handle: 1, controller: 1, sessionId: "test", uri: { path: "/workspace/review.ts" }, collapsibleState: 1, canReply: true as boolean | { name: string }, focusRevision: 0, focus: 1, comments: [{ id: 1, author: { name: "Reviewer" }, body: "Use **literal** syntax and [brackets](example).\nKeep this line.", mode: 1 }] };
if (scenario === "overflow") {
  thread.uri.path = `/workspace/${"long-module-name-".repeat(15)}.ts`;
  thread.comments[0]!.author.name = "Reviewer".repeat(20);
  thread.comments[0]!.body = "https://example.invalid/" + "longpath".repeat(40);
}
if (scenario === "reply-name") thread.canReply = { name: "Alice" };
const threads = reactive(new Map([[thread.key, thread]]));
const comments = {
  threads,
  controllerFor: () => ({ options: {}, contributions: { menus: { "comments/commentThread/context": [{}] } } }),
  actions: (_thread: unknown, location: string) => location === "comments/commentThread/context" ? [{ command: "reply", title: "Send reply", enabled: true }] : [],
  invoke: async () => {}, activate: async () => {}, reveal: async () => {}, toggle: async () => {},
};
const host = {
  comments, commentMenu: createCommentMenu(),
  viewsWelcome: [{ view: "welcome", contents: "Run [Initialize](command:initialize) to get started.\n[Open project](command:openProject)" }],
  evaluateWhen: () => true, executeCommand: async () => {},
};
const store = new UiWebviewService();
for (const id of ["static", "scripted"]) {
  const panel = store.create(id, "audit", `${id} preview`);
  panel.enableScripts = id === "scripted";
  panel.html = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-extension'; style-src ${id === "scripted" ? "'nonce-extension'" : "'unsafe-inline'"}"><style nonce="extension">button { border-radius: 7px; }</style></head><body><h2>Extension preview</h2><p>Theme colors and fonts should match the workbench.</p><button>Continue</button><input aria-label="Preview draft"><script nonce="extension">document.body.dataset.extensionReady = 'yes'; window.addEventListener('message', () => { document.body.dataset.messageCount = String(Number(document.body.dataset.messageCount ?? 0) + 1); });</script></body></html>`;
}
export function updateThread() {
  const previous = threads.get("review")!;
  threads.set("review", { ...previous, focusRevision: 1 });
};
export function refreshThread() {
  const previous = threads.get("review")!;
  threads.set("review", { ...previous, comments: [...previous.comments] });
};
const app = createApp({ setup: () => () => h("main", { style: "position:absolute;top:24px;left:24px;width:320px" }, [
  h("h2", "Extension review"),
  scenario === "welcome" ? h(ExtensionWelcomeView, { viewId: "welcome" }) : scenario === "theme" ? h("div", [h(WebviewPanelView, { webviewId: "static", style: "height:180px" }), h(WebviewPanelView, { webviewId: "scripted", style: "height:180px" })]) : h(ExtensionCommentsPanel),
  h("input", { "aria-label": "Other input" }),
]) });
app.provide(scopeKey, { get(id: unknown) {
  if (id === ExtensionHostClientService) return host;
  if (id === UiWebviewService) return store;
  if (id === UiWorkbenchService) return { theme: ref("dark") };
  if (id === MarkdownHighlighterService) return { load: async () => {} };
  throw new Error(`Unexpected dependency: ${String(id)}`);
} } as never);
app.mount("#app");
