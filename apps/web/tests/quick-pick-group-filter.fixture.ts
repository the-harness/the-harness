import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h } from "vue";
import "../src/style.css";
const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
const service = scope.get(UiQuickInputService);
export function show() {
  void service.showQuickPickMany([
    { label: "Languages", separator: true },
    { label: "TypeScript" },
    { label: "Tools", separator: true },
    { label: "Vite" },
  ], { title: "Grouped candidates" });
}
createApp({ setup() { provideScope(scope); return () => [h("button", { onClick: show }, "Open grouped picker"), h(QuickInputModal)]; } }).mount("#app");
