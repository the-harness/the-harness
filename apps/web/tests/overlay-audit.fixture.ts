import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { ActionMenu, MenuAction } from "@harness/ui-menu";
import { CommandPalette } from "@harness/ui-quick-access";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";
const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
let input: UiQuickInputService;
const paletteOpen = ref(false);
const query = ref(">");
const previews = ref(0);
const actionDisabled = ref(true);
export function setActionDisabled(value: boolean) { actionDisabled.value = value; }
const commands = ref([{ id: "preview", title: "Preview candidate", icon: "", preview: () => { previews.value++; }, run() {} }]);
export const longLabel = "Candidate " + "M".repeat(40);
export function showLongPalette() { commands.value = [{ id: "long", title: longLabel, icon: "", preview() {}, run() {} }]; paletteOpen.value = true; }
export function showEmptyGroup() { input.createPicker({ items: [{ label: "No candidates", separator: true }], multiple: true, title: "Empty group", ignoreFocusOut: true }).show(); }
export function showLongPick() { void input.showQuickPick([{ label: longLabel }], { title: "Long label" }); }
export async function mount() {
  await scope.ready();
  input = scope.get(UiQuickInputService);
  createApp({ setup() {
    provideScope(scope);
    return () => [
      h("button", { onClick: () => { paletteOpen.value = true; } }, "Open preview palette"),
      h("button", { onClick: () => { void input.showInputBox({ title: "Long prompt", prompt: "Confirm this item before continuing. ".repeat(200) }); } }, "Open long input"),
      h("button", { onClick: () => { void input.showQuickPickMany([{ label: "Alpha" }, { label: "Beta" }], { title: "Multiple" }); } }, "Open multiple"),
      h(ActionMenu, { label: "Disabled actions", disabled: actionDisabled.value, groups: [{ id: "test", items: [{ item: MenuAction.create({ id: "run", label: "Run action", run() {} }) }] }] }, () => "Disabled actions"),
      h("output", { "aria-label": "Preview count", style: "position:fixed; left:12px; bottom:12px" }, `Preview count: ${previews.value}`),
      h(CommandPalette, { modelValue: paletteOpen.value, "onUpdate:modelValue": (value: boolean) => { paletteOpen.value = value; }, query: query.value, "onUpdate:query": (value: string) => { query.value = value; }, commands: commands.value }),
      h(QuickInputModal),
    ];
  } }).mount("#app");
}
