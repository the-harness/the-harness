import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { ActionMenu, Menu, MenuAction } from "@harness/ui-menu";
import { CommandPalette } from "@harness/ui-quick-access";
import { QuickInputModal, UiQuickInputService, type QuickPickItem } from "@harness/ui-quick-input";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
await scope.ready();
const service = scope.get(UiQuickInputService);
const action = { icon: "i-codicon-close", tooltip: "Remove candidate" };
const items: QuickPickItem[] = Array.from({ length: 40 }, (_, i) => ({ label: `Candidate ${String(i + 1).padStart(2, "0")}`, buttons: [action] }));
const picker = service.createPicker({ title: "Choose candidates", items, multiple: true });
const palette = ref(false);
const query = ref(">");
const shortcut = { formatted: { value: Array(16).fill("Ctrl+Shift+Alt+K").join(" ") } };
const menu = new Menu({ actions: () => [MenuAction.create({ id: "open", label: "Open candidate", shortcut, run() {} })] });
const longLabel = "A very long candidate label that must remain readable when the picker is narrow ".repeat(3).trim();
export function update(patch: Parameters<typeof picker.update>[0]) { picker.update(patch); }
export function show(mode: string) {
  if (mode === "menu") return;
  if (mode === "palette") { palette.value = true; return; }
  if (mode === "groups") picker.update({ items: [{ label: "Empty group", separator: true }, { label: "Candidates", separator: true }, ...items, { label: "Trailing group", separator: true }] });
  if (mode === "busy") picker.update({ items: [], busy: true });
  if (mode === "long") picker.update({ items: [{ label: longLabel, description: "A long description ".repeat(30).trim(), detail: "A long detail ".repeat(30).trim() }] });
  picker.show();
}
export function mount() {
  createApp({ setup() {
    provideScope(scope);
    return () => h("main", { style: "padding: 120px 24px" }, [
      h("h1", { style: "font-size: 18px" }, "Quick input interactions"),
      h(ActionMenu, { label: "Candidate actions", groups: menu.resolve(undefined) }, () => "Actions"),
      h(CommandPalette, { modelValue: palette.value, "onUpdate:modelValue": (v: boolean) => { palette.value = v; }, query: query.value, "onUpdate:query": (v: string) => { query.value = v; }, commands: [{ id: "one", title: longLabel, description: "Candidate description", icon: "", shortcut, run() {} }] }),
      h(QuickInputModal),
    ]);
  } }).mount("#app");
}
