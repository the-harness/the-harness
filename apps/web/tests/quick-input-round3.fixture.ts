import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h } from "vue";
import "../src/style.css";
const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
const service = scope.get(UiQuickInputService);
const items = [{ label: "Candidates", separator: true }, ...Array.from({ length: 40 }, (_, index) => ({ label: `Candidate ${String(index + 1).padStart(2, "0")}` }))];
let result: unknown;
const picker = service.createPicker({ items, title: "Candidate selection" });
export function mount(pending = false) {
  if (pending) void service.showQuickPick(items, { title: "Queued candidates" }).then(value => { result = value; });
  createApp({ setup() { provideScope(scope); return () => h(QuickInputModal); } }).mount("#app");
  if (!pending) picker.show();
}
export function activateLast() { picker.update({ activeItems: [items.at(-1)!] }); }
export function selectionResult() { return result; }
