import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { ActionMenu, ContextMenu, Menu, MenuAction } from "@harness/ui-menu";
import { CommandPalette } from "@harness/ui-quick-access";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
await scope.ready();
const service = scope.get(UiQuickInputService);
const palette = ref(false);
const query = ref(">");
const outsideClicks = ref(0);
const itemActions = ref(0);
const titleActions = ref(0);
const button = { icon: "i-codicon-close", tooltip: "Remove candidate" };
const items = Array.from({ length: 30 }, (_, index) => ({ label: `Candidate ${String(index + 1).padStart(2, "0")}`, buttons: [button] }));
const picker = service.createPicker({ title: "Choose candidates", items, multiple: true, buttons: [{ icon: "i-codicon-refresh", tooltip: "Refresh candidates" }] }, {
  onItemButton() { itemActions.value++; },
  onButton() { titleActions.value++; },
});
const groups = new Menu({ actions: () => [MenuAction.create({ id: "one", label: "Open candidate", run() {} })] }).resolve(undefined);

export function showMultiple() { picker.update({ selectedItems: [items[0]!] }); picker.show(); }
export function openPalette() { palette.value = true; }

createApp({ setup() {
  provideScope(scope);
  return () => h("main", { style: "padding: 120px 24px 24px" }, [
    h("h1", { style: "font-size: 18px" }, "Quick input and menu interactions"),
    h("button", { onClick: openPalette }, "Open palette"),
    h("button", { onClick: showMultiple }, "Open multi pick"),
    h("button", { onClick: () => outsideClicks.value++ }, "Outside action"),
    h("input", { "aria-label": "Outside editor", style: "display: block; margin-top: 12px" }),
    h("output", { "aria-label": "Outside activations" }, String(outsideClicks.value)),
    h("output", { "aria-label": "Item actions", style: "display: block" }, String(itemActions.value)),
    h("output", { "aria-label": "Title actions", style: "display: block" }, String(titleActions.value)),
    h(ActionMenu, { label: "Candidate actions", groups }, () => "Actions"),
    h(ContextMenu, { label: "Candidate context", groups }, () => h("button", "Context target")),
    h(CommandPalette, { modelValue: palette.value, "onUpdate:modelValue": (value: boolean) => { palette.value = value; }, query: query.value, "onUpdate:query": (value: string) => { query.value = value; }, commands: items.map((item, index) => ({ id: String(index), title: item.label, icon: "", run() {} })) }),
    h(QuickInputModal),
  ]);
} }).mount("#app");
