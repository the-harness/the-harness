import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService, type NotificationOptions } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { createApp, h } from "vue";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provide(UiStorageService);
scope.provide(UiNotificationService);
await scope.ready();
const notifications = scope.get(UiNotificationService);

createApp({
  setup() {
    provideScope(scope);
    return () => h(NotificationCenter);
  },
}).mount("#app");

export function show(options: NotificationOptions): Promise<number | undefined> {
  return notifications.showMessage(options);
}

export function toastCount(): number {
  return notifications.prompts.value.length;
}
