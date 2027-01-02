import { createApp, h, reactive } from "vue";
import { scopeKey } from "@harness/ui-di";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { createCommentMenu } from "../../../packages/vscode-ext-host/src/menus.ts";
import ExtensionCommentsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionCommentsPanel.vue";
import "../src/style.css";
import "virtual:uno.css";

const calls = reactive<string[]>([]);
const special = new URLSearchParams(location.search).has("percent");
const threads = new Map(["alpha", "beta"].map((sessionId) => {
  const key = JSON.stringify([sessionId, 1]);
  return [key, { key, sessionId, handle: 1, controller: 1, uri: { path: special ? "/workspace/100% ready.ts" : `/workspace/${sessionId}.ts` }, collapsibleState: 1, canReply: true, comments: [], focusRevision: 0 }];
}));
const comments = {
  threads,
  controllerFor: () => ({ options: { prompt: "Reply" }, contributions: { menus: { "comments/commentThread/context": [{}] } } }),
  actions: (_thread: unknown, location: string) => location === "comments/commentThread/context" ? [{ command: "reply", title: "Send reply", enabled: true }] : [],
  async invoke(_key: string, _command: string, _id: undefined, text: string) {
    calls.push(text);
    await new Promise((resolve) => setTimeout(resolve, 1600));
  },
  activate: async () => {},
  reveal: async () => {},
  toggle: async () => {},
};
const app = createApp({ setup: () => () => h("main", { style: "width: 360px; margin: 24px;" }, [
  h("h2", "Extension review comments"),
  h(ExtensionCommentsPanel),
  h("p", { "data-testid": "calls" }, `Submitted replies: ${calls.length}`),
]) });
app.provide(scopeKey, { get(id: unknown) { if (id === ExtensionHostClientService) return { comments, commentMenu: createCommentMenu() }; throw new Error(`Unexpected dependency: ${String(id)}`); } } as never);
app.mount("#app");
