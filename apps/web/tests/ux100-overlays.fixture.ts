import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { CommandPalette, type QuickAccessItem } from "@harness/ui-quick-access";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
let service: UiQuickInputService;
const palette = ref(false);
const commands = ref<QuickAccessItem[]>([]);
let result: unknown;
let disabledInput: ReturnType<UiQuickInputService["createTextInput"]>;
function command(id: string): QuickAccessItem { return { id, title: `Candidate ${id}`, icon: "", run() {} }; }
export async function mount(initialOpen = false) {
  await scope.ready();
  service = scope.get(UiQuickInputService);
  commands.value = Array.from({ length: 40 }, (_, index) => command(String(index + 1).padStart(2, "0")));
  palette.value = initialOpen;
  createApp({ setup() {
    provideScope(scope);
    return () => [
      h("button", { onClick: () => { palette.value = true; } }, "Open palette"),
      h(CommandPalette, { modelValue: palette.value, "onUpdate:modelValue": (value: boolean) => { palette.value = value; }, commands: commands.value }),
      h(QuickInputModal),
    ];
  } }).mount("#app");
}
export function showMultiple() {
  void service.showQuickPickMany([{ label: "Group", separator: true, picked: true }, { label: "Alpha", picked: true }, { label: "Beta" }], { title: "Choose items" }).then(value => { result = value; });
}
export function showValidated() {
  void service.showInputBox({ title: "Validated input", value: "bad", validateInput: value => value === "bad" ? "Rejected: bad" : undefined }).then(value => { result = value; });
}
export function prependCommands() { commands.value = [...Array.from({ length: 40 }, (_, index) => command(`new-${index}`)), ...commands.value]; }
export function selectionResult() { return result; }
export function showBusy() { service.createPicker({ items: [{ label: "Waiting" }], title: "Loading candidates", busy: true }).show(); }

export function showRetryValidation() {
  let attempts = 0;
  void service.showInputBox({ title: "Retry validation", value: "same", validateInput: () => ++attempts === 1 ? "Resource is unavailable" : undefined }).then(value => { result = value; });
}
export function showDisabledInput() {
  disabledInput = service.createTextInput({ title: "Disabled input", enabled: false, value: "Ready when enabled" });
  disabledInput.show();
}
export function enableInput() { disabledInput.update({ enabled: true }); }
