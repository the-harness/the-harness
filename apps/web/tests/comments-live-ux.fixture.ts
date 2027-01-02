import { createApp, h, reactive, shallowReactive } from "vue";
import { scopeKey } from "@harness/ui-di";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { createCommentMenu } from "../../../packages/vscode-ext-host/src/menus.ts";
import ExtensionCommentsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionCommentsPanel.vue";
import "../src/style.css";
import "virtual:uno.css";

const scenario = new URLSearchParams(location.search).get("scenario");
const calls = reactive<string[]>([]);
const createThread = () => ({ key: "review", sessionId: "extension", handle: 1, controller: 1, uri: { path: "/workspace/review.ts" }, collapsibleState: 1, canReply: true, comments: [{ id: 1, author: { name: "Reviewer" }, body: "Please check this change before replying.", mode: 1 }], focusRevision: 0 });
const threads = reactive(new Map([["review", createThread()]]));
const pending: { resolve: () => void; reject: (error: Error) => void }[] = [];
const comments = {
  threads,
  controllerFor: () => ({ options: { prompt: "Reply" }, contributions: { menus: { "comments/commentThread/context": [{}] } } }),
  actions: (_thread: unknown, location: string) => location === "comments/commentThread/context" ? [{ command: "reply", title: "Send reply", enabled: true }] : [],
  async invoke(_key: string, _command: string, _id: undefined, text: string) {
    calls.push(text);
    if (scenario === "error") throw new Error("The review service is unavailable. Your reply was not sent.");
    await new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
  },
  activate: async () => {}, reveal: async () => {}, toggle: async () => {},
};
const host = shallowReactive({ comments, commentMenu: createCommentMenu() });
export function removeThread() { threads.delete("review"); }
export function recreateThread() { threads.set("review", createThread()); }
export function refreshThread() { threads.set("review", { ...threads.get("review")! }); }
export function replaceOwner() { host.comments = { ...comments, threads: reactive(new Map([["review", createThread()]])) }; }
export function finishReply(failed = false) {
  const request = pending.shift();
  if (failed) request?.reject(new Error("The old review service disconnected."));
  else request?.resolve();
}
const app = createApp({ setup: () => () => h("main", { style: "width: 280px; margin: 24px;" }, [
  h("h2", "Extension review comments"),
  h(ExtensionCommentsPanel),
  h("output", `Submitted replies: ${calls.length}`),
]) });
app.provide(scopeKey, { get(id: unknown) { if (id === ExtensionHostClientService) return host; throw new Error(`Unexpected dependency: ${String(id)}`); } } as never);
app.mount("#app");
