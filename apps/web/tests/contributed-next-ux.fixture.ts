import { createApp, h, reactive, ref } from "vue";
import { scopeKey } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiWebviewService } from "@harness/ui-webview";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { emptyMenuContributions } from "../../../packages/vscode-ext-host/src/menu-contributions.ts";
import { createCommentMenu, createExtensionTreeMenu } from "../../../packages/vscode-ext-host/src/menus.ts";
import ExtensionCommentsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionCommentsPanel.vue";
import ExtensionTreeViewsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionTreeViewsPanel.vue";
import ExtensionWelcomeView from "../../../packages/vscode-ext-host/src/components/ExtensionWelcomeView.vue";
import { createContributedPanel } from "./contributed-panel.ts";
import "../src/style.css";
import "virtual:uno.css";

const scenario = new URLSearchParams(location.search).get("scenario") ?? "welcome-title";
const calls = ref(0);
const allowed = ref(false);
const resolutionAllowed = ref(false);
let finishWelcome: (() => void) | undefined;
export function finishWelcomeCommand() { finishWelcome?.(); }
export function allowCommands() { allowed.value = true; }
export function allowResolution() { resolutionAllowed.value = true; }
const store = new UiWebviewService();
const thread = () => ({ key: "review", handle: 1, controller: 1, sessionId: "extension", uri: { path: "/workspace/review.ts" }, collapsibleState: 1, canReply: true, focusRevision: 0, comments: [{ id: 1, author: { name: "Reviewer" }, body: "Please add a reply to this review.", mode: 1 }] });
const threads = reactive(new Map([["review", thread()]]));
const commands = [{ command: "refresh", title: "Refresh preview", icon: "i-codicon-refresh", enablement: scenario === "tree-enablement" ? "canRun" : undefined }, { command: "inspect", title: "Inspect resource", icon: "i-codicon-search", enablement: "canRun" }];
const host = {
  webviewPanels: store.panels,
  viewContainers: [{ id: "extension", title: "Extension", icon: "i-codicon-preview", location: "right", views: [{ id: "preview", name: "Extension preview", type: "webview" }] }],
  activateView: () => {},
  async resolveWebviewView() {
    if (!resolutionAllowed.value && scenario === "webview-resolve") throw new Error("The preview connection failed. Try opening it again.");
    const panel = store.create("wv-preview", "preview", "Extension preview");
    panel.html = "<h2>Preview connected</h2>";
  },
  treeViews: reactive(new Map([["resources", { viewId: "resources", title: "Resources", revision: 1, focusRevision: 0, selection: [] as string[] }]])),
  treeMenu: createExtensionTreeMenu(),
  commentMenu: createCommentMenu(),
  menuContributions: { ...emptyMenuContributions, commands, viewTitle: [{ command: "refresh", group: "navigation" }], viewItemContext: [{ command: "inspect", group: "inline" }, { command: "inspect", group: "navigation" }] },
  viewsWelcome: [{ view: "welcome", contents: scenario === "welcome-title" ? '[Open workspace](command:open "Choose a workspace folder")\nRead the [extension guide](https://example.com/guide "Read setup instructions").' : "[Create workspace](command:create)" }],
  evaluateWhen: (when: string | undefined) => when !== "canRun" || allowed.value,
  async executeCommand() {
    calls.value++;
    if (scenario === "webview-action") throw new Error("The extension could not refresh this preview.");
    if (scenario === "welcome-pending") await new Promise<void>(resolve => { finishWelcome = resolve; });
  },
  getTreeChildren: async () => [{ id: "resource", label: "Review resource", collapsibleState: 0 }],
  setTreeSelection: async () => true,
  notifyTreeExpansion: async () => {},
  comments: {
    threads,
    controllerFor: () => ({ options: {}, contributions: { menus: { "comments/commentThread/context": [{}] } } }),
    actions: (_thread: unknown, location: string) => location === "comments/commentThread/context" ? [{ command: "reply", title: "Send reply", enabled: true }] : [],
    activate: async () => {},
    invoke: async () => { throw new Error("The removed thread could not receive this reply."); },
    reveal: async () => {}, toggle: async () => {},
  },
};
const container = scenario.startsWith("webview") ? await createContributedPanel(host) : undefined;
const app = createApp({ setup: () => () => h("main", { style: "width:340px;margin:24px;border:1px solid #555;padding:12px" }, [
  h("h2", "Extension contributions"),
  scenario.startsWith("welcome") ? h(ExtensionWelcomeView, { viewId: "welcome" }) : container ? h(container) : scenario === "comments-recycle" ? h(ExtensionCommentsPanel) : h(ExtensionTreeViewsPanel),
  scenario === "comments-recycle" ? h("div", [h("button", { onClick: () => threads.delete("review") }, "Remove thread"), h("button", { onClick: () => threads.set("review", thread()) }, "Create new thread")]) : null,
  h("output", { style: "display:block;margin-top:16px" }, `Commands executed: ${calls.value}`),
]) });
app.provide(scopeKey, { get(id: unknown) {
  if (id === ExtensionHostClientService) return host;
  if (id === UiWebviewService) return store;
  if (id === UiCommandsService) return { execute: async () => { calls.value++; } };
  throw new Error(`Unexpected service: ${String(id)}`);
}, getOptional: () => undefined } as never);
app.mount("#app");
