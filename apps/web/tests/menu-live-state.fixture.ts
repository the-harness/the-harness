import { ActionMenu, ContextMenu, Menu, MenuAction, MenuSubmenu } from "@harness/ui-menu";
import { computed, createApp, h, nextTick, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const version = ref(0);
const disabled = ref(false);
const long = ref(false);
const results = ref<string[]>([]);
const oldRun = () => { results.value.push("old"); };
const newRun = () => { results.value.push("new"); };
const childRun = () => { results.value.push("child"); };
const submenu = new Menu({ children: () => [MenuAction.create({ id: "child", label: "Child action", run: childRun })] });
const menu = new Menu({ actions: () => [
  MenuAction.create({ id: "replace", label: version.value ? "New action" : "Old action", run: version.value ? newRun : oldRun }),
  MenuSubmenu.create({ id: "submenu", label: "Submenu", disabled: disabled.value, menu: submenu }),
  ...Array.from({ length: long.value ? 40 : 0 }, (_, index) => MenuAction.create({
    id: `extra-${index}`, label: `Extra ${index}`, run: () => { results.value.push(`extra-${index}`); },
  })),
] });
const groups = computed(() => menu.resolve(undefined));

export async function replaceAction() { version.value++; await nextTick(); }
export async function setSubmenuDisabled(value: boolean) { disabled.value = value; await nextTick(); }
export async function setLong(value: boolean) { long.value = value; await nextTick(); }

export function mount() {
  createApp({ setup: () => () => h("main", { style: "padding: 80px 40px; font-size: 13px" }, [
    h("p", "Shared menus with reactive action and submenu state"),
    h(ActionMenu, { label: "Live action menu", groups: groups.value, align: "start" }, () => "Action menu"),
    h(ContextMenu, { label: "Live context menu", groups: groups.value }, () => h("button", "Context menu")),
    h("output", { "aria-label": "Executed actions", style: "position: fixed; right: 40px; top: 120px" }, results.value.join(", ") || "none"),
    h("p", { style: "position: fixed; right: 40px; top: 150px" }, `Replacement: ${version.value}; submenu disabled: ${disabled.value}`),
  ]) }).mount("#app");
}
