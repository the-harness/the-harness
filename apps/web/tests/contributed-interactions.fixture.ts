import { createApp, h, reactive, ref } from "vue";
import { scopeKey } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiWebviewService, WebviewPanelView } from "@harness/ui-webview";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { emptyMenuContributions } from "../../../packages/vscode-ext-host/src/menu-contributions.ts";
import { createCommentMenu, createExtensionTreeMenu } from "../../../packages/vscode-ext-host/src/menus.ts";
import ExtensionCommentsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionCommentsPanel.vue";
import ExtensionTreeViewsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionTreeViewsPanel.vue";
import ExtensionWelcomeView from "../../../packages/vscode-ext-host/src/components/ExtensionWelcomeView.vue";
import { createContributedPanel } from "./contributed-panel.ts";
import "../src/style.css";
import "virtual:uno.css";

const scenario = new URLSearchParams(location.search).get("scenario") ?? "tree";
const showPreview = ref(true);
export function togglePreview() { showPreview.value = !showPreview.value; }
export function focusTree() { tree.focusRevision++; }
const tree = reactive({ setVisible() {}, viewId: "resources", title: "Extension resources", revision: 1, focusRevision: 0, selection: [] as string[] });
let finishLoading: (() => void) | undefined;
const loading = new Promise<void>(resolve => { finishLoading = resolve; });
export function finishTreeLoading() { finishLoading?.(); }
const longLabel = "ExtensionResourceWithAnUnusuallyLongNameThatNeedsToRemainReadableOnHover";
let failOpen = true;
const webviews = new UiWebviewService();
const host = {
  webviewPanels: webviews.panels,
  viewContainers: [{ id: "contributed", title: "Contributed", icon: "i-codicon-list-tree", location: "right", views: [{ id: "webview", when: "preview", name: scenario === "container-overflow" ? "ExtensionTitle".repeat(25) : "Preview", type: "webview" }, { id: "resources", name: "Resources", type: "tree" }] }],
  activateView: () => {}, resolveWebviewView: async () => {},
  treeViews: reactive(new Map([[tree.viewId, tree]])),
  treeMenu: createExtensionTreeMenu(),
  commentMenu: createCommentMenu(),
  menuContributions: emptyMenuContributions,
  viewsWelcome: [{ view: "resources", contents: "No resources found.\n[Create resource](command:create)" }, { view: "welcome", contents: scenario === "welcome-long" ? `[${"Configure".repeat(22)}](command:configure)` : "[Initialize resources](command:initialize)" }],
  evaluateWhen: (when?: string) => when !== "preview" || showPreview.value,
  async executeCommand() { throw new Error("The extension could not initialize resources. Please retry."); },
  async getTreeChildren(_viewId: string, parentId?: string) {
    if (scenario === "tree-loading") await loading;
    if (parentId === "folder") return [{ id: "child", label: "Child resource", collapsibleState: 0 }];
    return [{ id: "folder", label: "Resource folder", collapsibleState: 1 }, { id: "first", label: "First resource", collapsibleState: 0, command: { command: "open" } }, { id: "long", label: longLabel, collapsibleState: 0 }];
  },
  setTreeSelection: async () => true,
  notifyTreeExpansion: async () => {},
  comments: {
    threads: reactive(new Map([1, 2].map(handle => [`review-${handle}`, { key: `review-${handle}`, handle, controller: 1, sessionId: "review", uri: { path: `/workspace/review-${handle}.ts` }, collapsibleState: 1, canReply: true, focusRevision: 0, focus: 1, comments: [] }]))),
    controllerFor: () => ({ options: {}, contributions: { menus: { "comments/commentThread/context": [{}] } } }),
    actions: (_thread: unknown, location: string) => location === "comments/commentThread/context" ? [{ command: "reply", title: "Reply", enabled: true }] : [],
    activate: async () => {}, invoke: async () => {}, reveal: async () => {}, toggle: async () => {},
  },
};
export function focusComment(handle: number) {
  const previous = host.comments.threads.get(`review-${handle}`)!;
  host.comments.threads.set(previous.key, { ...previous, focusRevision: handle });
}
export function removeLatestComment() { host.comments.threads.delete("review-2"); }
webviews.create("wv-webview", "test", scenario === "container-overflow" ? "ExtensionTitle".repeat(25) : "Current extension preview");
const panel = webviews.create("csp", "test", "Extension CSP preview");
panel.enableScripts = true;
panel.html = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; script-src-elem 'nonce-extension'"></head><body><h2>Extension preview</h2><output>Waiting for extension API</output><script nonce="extension">const api = acquireVsCodeApi(); document.querySelector('output').textContent = 'Extension API ready'; api.postMessage('ready');</script></body></html>`;
const container = scenario.startsWith("container") ? await createContributedPanel(host) : undefined;
const app = createApp({ setup: () => () => h("main", { style: "width:280px;margin:24px;border:1px solid #555;padding:8px" }, [
  h("h2", "Contributed view"),
  container ? h(container) : scenario.startsWith("welcome") ? h(ExtensionWelcomeView, { viewId: "welcome" }) : scenario === "comment-focus" ? h(ExtensionCommentsPanel) : scenario === "webview-csp" ? h(WebviewPanelView, { webviewId: "csp", style: "height:240px" }) : h(ExtensionTreeViewsPanel),
  h("input", { "aria-label": "Other input" }),
]) });
app.provide(scopeKey, { get(id: unknown) {
  if (id === ExtensionHostClientService) return host;
  if (id === UiWebviewService) return webviews;
  if (id === UiCommandsService) return { execute: async () => {
    if (!failOpen) return;
    failOpen = false;
    throw new Error("The extension could not open this resource. Please retry.");
  } };
  throw new Error(`Unexpected service: ${String(id)}`);
}, getOptional: () => undefined } as never);
app.mount("#app");
