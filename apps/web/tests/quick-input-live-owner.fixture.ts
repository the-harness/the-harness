import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService, type QuickPickItem } from "@harness/ui-quick-input";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
await scope.ready();
const service = scope.get(UiQuickInputService);
const accepted = ref("None");
const action = ref("None");
const button = { icon: "i-codicon-play", tooltip: "Stage action" };
const replacementButton = { icon: "i-codicon-close", tooltip: "Production action" };
const first = { label: "Staging", buttons: [button] };
const second = { label: "Production", buttons: [replacementButton] };
let reorderOnActivation = false;
const picker = service.createPicker<QuickPickItem>(
  { title: "Live choices", items: [first, second], buttons: [button] },
  {
    onActiveChange(items) {
      if (reorderOnActivation && items[0] === second) {
        reorderOnActivation = false;
        picker.update({ items: [second, first] });
      }
    },
    onAccept() { accepted.value = picker.state.selectedItems.map(item => item.label).join(", ") || "None"; },
    onButton(button) { action.value = button.tooltip ?? button.icon; },
    onItemButton(item, button) { action.value = `${item.label}: ${button.tooltip}`; },
  },
);
const textInput = service.createTextInput(
  { title: "Live input", value: "Keep this input", actions: [button] },
  { onAction(button) { action.value = button.tooltip ?? button.icon; } },
);
const replacementPicker = service.createPicker(
  { title: "Replacement choices", items: [first], buttons: [button] },
  { onButton(button) { action.value = `Replacement: ${button.tooltip}`; } },
);

export function mount(multiple = false) {
  picker.update({ multiple, items: [first, second], activeItems: [first], selectedItems: [] });
  createApp({ setup() {
    provideScope(scope);
    return () => h("main", { style: "padding: 120px 24px" }, [
      h("h1", { style: "font-size: 18px" }, "Live picker interaction results"),
      h("p", `Accepted choice: ${accepted.value}`),
      h("p", `Invoked action: ${action.value}`),
      h(QuickInputModal),
    ]);
  } }).mount("#app");
  picker.show();
}

export function replaceRows() { picker.update({ items: [second] }); }
export function removeLastRow() { picker.update({ items: [first] }); }
export function reverseRows() { picker.update({ items: [second, first] }); }
export function reverseOnNextActivation() { reorderOnActivation = true; }
export function replaceHeaderButton() { picker.update({ buttons: [replacementButton] }); }
export function replacePicker() { replacementPicker.show(); }
export function showTextInput() { textInput.show(); }
export function replaceTextAction() { textInput.update({ actions: [replacementButton] }); }
export function replaceItemButton() {
  first.buttons = [replacementButton];
  picker.update({ items: [first, second] });
}
export function result() { return { accepted: accepted.value, action: action.value, selected: picker.state.selectedItems.map(item => item.label) }; }
