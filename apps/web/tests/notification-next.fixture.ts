import { createApp, effectScope, h, ref, shallowRef } from "vue";
import { scopeKey } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService, type NotificationOptions } from "@harness/ui-notifications";
import { AskUserCard, UserInputInteraction, type InteractionResult, type UserInputQuestion, type UserInputResponse } from "@harness/user-interaction/ui";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import ExtensionProgressOverlay from "../../../packages/vscode-ext-host/src/components/ExtensionProgressOverlay.vue";
import { createMainThreadProgress } from "../../../packages/vscode-ext-host/src/main-thread/progress.ts";
import "../src/style.css";
import "virtual:uno.css";

document.documentElement.dataset.theme = "dark";
const notifications = effectScope().run(() => new UiNotificationService())!;
const progress = createMainThreadProgress(() => {});
const request = shallowRef<UserInputInteraction>();
const result = ref<InteractionResult<UserInputResponse>>();
export function show(options: NotificationOptions) { void notifications.showMessage(options); }
export function startProgress(id: string, title: string, message = "", location = 15, cancellable = true) {
  progress.handle("window.progressStart", [id, title, location, cancellable]);
  if (message) progress.handle("window.progressReport", [id, title, message]);
}
export function ask(questions: readonly UserInputQuestion[]) { request.value = UserInputInteraction.create({ questions }); }
export function answer() { return result.value; }
const app = createApp({
  setup: () => () => h("main", { style: { padding: "20px", maxWidth: "440px" } }, [
    h("h1", { style: { fontSize: "16px", marginBottom: "12px" } }, "Notifications and agent prompts"),
    request.value ? h(AskUserCard, { request: request.value, resolve: async (value: InteractionResult<UserInputResponse>) => { result.value = value; return false; } }) : null,
    h(NotificationCenter), h(ExtensionProgressOverlay),
  ]),
});
function get(service: unknown) {
  if (service === UiNotificationService) return notifications;
  if (service === ExtensionHostClientService) return { progressEntries: progress.entries, cancelProgress: progress.cancel };
}
app.provide(scopeKey, { get, getOptional: get } as never).mount("#app");
