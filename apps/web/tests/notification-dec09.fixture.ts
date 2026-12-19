import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import { createApp, effectScope, h, reactive, ref } from "vue";
import { scopeKey } from "@harness/ui-di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { NotificationCenter, UiNotificationService, type NotificationOptions } from "@harness/ui-notifications";
import { AskUserCard, UserInputInteraction, type UserInputQuestion } from "@harness/user-interaction/ui";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import ChatInputNotifications from "../../../packages/vscode-ext-host/src/components/ChatInputNotifications.vue";
import ExtensionProgressOverlay from "../../../packages/vscode-ext-host/src/components/ExtensionProgressOverlay.vue";
import { createMainThreadProgress } from "../../../packages/vscode-ext-host/src/main-thread/progress.ts";
import type { ChatInputNotificationState } from "../../../packages/vscode-ext-host/src/main-thread/chat-input.ts";
import "../src/style.css";
import "virtual:uno.css";

document.documentElement.dataset.theme = "dark";
const notifications = effectScope().run(() => new UiNotificationService())!;
const inputNotifications = reactive(new Map<string, ChatInputNotificationState>());
const request = ref<UserInputInteraction>();
const workspaceAction = ref(false);
const progress = createMainThreadProgress(() => {});
let rejectAction: (() => void) | undefined;
export function show(options: NotificationOptions) { void notifications.showMessage(options); }
export function ask(questions: readonly UserInputQuestion[]) { request.value = UserInputInteraction.create({ questions }); }
export function addInputNotification(id: string, message: string, description = "", label = "Retry") {
  inputNotifications.set(id, {
    key: id, hostSessionId: "workspace", id, severity: 1, message, description,
    actions: [{ label, commandId: "retry" }], dismissible: true, autoDismissOnMessage: false,
  });
}
export function failAction() { rejectAction?.(); }
export function startProgress(title: string) { progress.handle("window.progressStart", ["scan", title, 15, true]); }

const host = {
  chatInputNotifications: inputNotifications,
  progressEntries: progress.entries,
  cancelProgress: progress.cancel,
  runChatInputAction: () => new Promise<void>((_, reject) => {
    rejectAction = () => reject(new Error("Connection interrupted. Try again."));
  }),
  dismissChatInputNotification: async (id: string) => { inputNotifications.delete(id); },
};
const chats = { composer: () => ({ hooks: { submitMessage: { use() {} } } }) };
createApp({
  setup: () => () => h("main", { style: { width: "min(440px, 100%)", padding: "20px" } }, [
    h("h1", { style: { fontSize: "16px", marginBottom: "12px" } }, "Notifications and agent prompts"),
    h("button", { onClick: () => show({ message: "Confirm workspace update", detail: Array.from({ length: 35 }, (_, i) => `Line ${i + 1}: Review the workspace changes.`).join("\n"), severity: "warning", actions: ["Proceed"], modal: true }) }, "Open long confirmation"),
    request.value ? h(AskUserCard, { request: request.value, resolve: async () => { request.value = undefined; return true; } }) : null,
    h(ChatInputNotifications, { sessionId: brand<SessionId>("chat") }),
    h("textarea", { "aria-label": "Message composer", placeholder: "Message the agent", style: { width: "100%", marginTop: "12px" } }),
    h("button", { style: { position: "fixed", right: "20px", bottom: "15px", width: "160px", height: "26px" }, "aria-label": "Bottom workspace action", onClick: () => { workspaceAction.value = true; } }, "Open workspace"),
    workspaceAction.value ? h("p", { role: "status" }, "Workspace action activated") : null,
    h(NotificationCenter),
    h(ExtensionProgressOverlay),
  ]),
}).provide(scopeKey, {
  get(id: unknown) {
    if (id === UiNotificationService) return notifications;
    if (id === ExtensionHostClientService) return host;
    if (id === UiChatManagerService) return chats;
  },
} as never).mount("#app");
