import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const scope = Scope.createRoot();
scope.provide(UiNotificationService);
scope.provide(UiQuickInputService);
await scope.ready();
const notifications = scope.get(UiNotificationService);
const inputs = scope.get(UiQuickInputService);

export function show(mode: string) {
  if (mode === "input" || mode === "input-lines") {
    void inputs.showInputBox({ title: "Review deployment", prompt: mode === "input-lines" ? "First instruction.\nSecond instruction." : Array.from({ length: 35 }, (_, i) => `Line ${i + 1}: Review deployment instructions before confirming.`).join("\n") });
    return;
  }
  void notifications.showMessage({
    message: mode === "multiline" ? "Build finished\n2 warnings" : "Review workspace changes",
    detail: mode === "detail" ? "Two files were updated." : undefined,
    modal: mode === "modal" || mode === "modal-action",
    severity: "info",
    actions: mode.endsWith("action") ? ["ContinueWithTheSelectedWorkspaceAndKeepAllUnsavedChanges".repeat(2)] : mode === "modal" ? ["Continue"] : [],
    durationMs: 0,
  });
}

createApp({
  setup() {
    provideScope(scope);
    return () => [
      ...["toast", "multiline", "detail", "toast-action", "modal-action", "input", "input-lines"].map(mode => h("button", { onClick: () => show(mode) }, `Open ${mode}`)),
      h(NotificationCenter), h(QuickInputModal),
    ];
  },
}).mount("#app");
