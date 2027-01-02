import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { createApp, h } from "vue";
import "../src/style.css";
import "virtual:uno.css";

document.documentElement.dataset.theme = "dark";

const scope = Scope.createRoot();
scope.provide(UiNotificationService);
await scope.ready();

createApp({
  setup() {
    provideScope(scope);
    return () => h("main", { style: "padding: 24px" }, [
      h("button", { class: "button", onClick: showOriginal }, "Show notification"),
      h("button", { class: "button", style: "margin-left: 12px", onClick: () => replaceAndClickPreviousDismissButton() }, "Reload notification service"),
      h(NotificationCenter),
    ]);
  },
}).mount("#app");

class ReplacementNotifications extends UiNotificationService {}

export function showOriginal(): void {
  scope.get(UiNotificationService).notify("Original notification", 0);
}

export function replaceAndClickPreviousDismissButton(durationMs = 0) {
  const button = document.querySelector<HTMLButtonElement>('[aria-label="Dismiss notification"]')!;
  scope.provide(UiNotificationService, ReplacementNotifications);
  const replacement = scope.get(UiNotificationService);
  replacement.notify("Replacement notification", durationMs);
  button.click();
  return {
    replaced: replacement instanceof ReplacementNotifications,
    message: replacement.prompts.value[0]?.message ?? "",
  };
}

export function currentMessage(): string {
  return scope.get(UiNotificationService).prompts.value[0]?.message ?? "";
}

const pendingPrompts = new Map<string, Promise<number | undefined>>();

function showPrompts(label: string): void {
  const notifications = scope.get(UiNotificationService);
  pendingPrompts.set(
    `${label} toast`,
    notifications.showMessage({
      message: `${label} toast`,
      severity: "warning",
      actions: ["Keep", "Review"],
    }),
  );
  pendingPrompts.set(
    `${label} dialog`,
    notifications.showMessage({
      message: `${label} dialog`,
      detail: `${label} detail`,
      severity: "error",
      modal: true,
      actions: ["Continue", "Back"],
      cancelAction: 1,
    }),
  );
}

export function showOriginalPrompts(): void {
  showPrompts("Original");
}

export function replacePromptsAndClickPreviousAction(): void {
  const actions = document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button');
  const previousAction = Array.from(actions).find((button) => button.textContent?.trim() === "Continue");
  if (!previousAction) throw new Error("Original dialog action is missing");
  scope.provide(UiNotificationService, ReplacementNotifications);
  showPrompts("Replacement");
  previousAction.click();
}

export function promptResult(message: string): Promise<number | undefined> {
  const result = pendingPrompts.get(message);
  if (!result) throw new Error(`Missing prompt: ${message}`);
  return result;
}

export function showExpandable(): void {
  scope.get(UiNotificationService).notify("Original expandable notification", {
    detail: "Original notification detail",
    durationMs: 0,
  });
}
