import { Scope } from "@harness/di";
import { scopeKey } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService, type NotificationOptions } from "@harness/ui-notifications";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import ExtensionProgressOverlay from "../../../packages/vscode-ext-host/src/components/ExtensionProgressOverlay.vue";
import { createMainThreadProgress } from "../../../packages/vscode-ext-host/src/main-thread/progress.ts";
import { createApp, h } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const scope = Scope.createRoot();
scope.provide(UiNotificationService);
scope.provide(UiQuickInputService);
await scope.ready();
const notifications = scope.get(UiNotificationService);
const inputs = scope.get(UiQuickInputService);
const progress = createMainThreadProgress(() => {});
const host = { progressEntries: progress.entries, cancelProgress: progress.cancel };
export function show(options: NotificationOptions) { void notifications.showMessage(options); }
export function input() { void inputs.showInputBox({ title: "Name workspace", prompt: "Enter a name" }); }
export function startProgress(title: string) { progress.handle("window.progressStart", [title, title, 15, true]); }
export function reportProgress(title: string, message: string) { progress.handle("window.progressReport", [title, title, message]); }

createApp({
  setup() {
    return () => [
      h("button", { onClick: () => startProgress("Scan workspace") }, "Start progress"),
      h(NotificationCenter), h(QuickInputModal), h(ExtensionProgressOverlay),
    ];
  },
}).provide(scopeKey, {
  get(id: unknown) { return id === ExtensionHostClientService ? host : scope.get(id as never); },
} as never).mount("#app");
