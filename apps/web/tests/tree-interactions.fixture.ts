import { Tree, type TreeNode } from "@harness/ui-components-tree";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const nodes = ref<TreeNode[]>([
  { id: "apricot", label: "Apricot" },
  { id: "apple", label: "Apple" },
  { id: "branch", label: "Branch", children: [{ id: "child", label: "Child" }] },
  { id: "berry", label: "Berry" },
  { id: "description", label: "package.json", description: "/a/very/long/workspace/location/with/a/repeated/filename" },
  { id: "decoration", label: "modified.ts", decoration: { color: "#d99500", badge: "M" } },
  { id: "actions", label: "Row actions", decoration: { badge: "M" }, actions: [
    { id: "open", label: "Open row", icon: "i-codicon-go-to-file" },
    { id: "disabled", label: "Disabled action", icon: "i-codicon-lock", disabled: true },
    { id: "rename", label: "Rename row", icon: "i-codicon-edit" },
  ] },
]);
const expanded = ref(["branch"]);
const selected = ref<string[]>([]);

createApp({ setup: () => () => h("main", { style: "padding:24px;width:320px" }, [
  h("button", { type: "button" }, "Before tree"),
  h(Tree, {
    nodes: nodes.value, height: 264, ariaLabel: "Interaction review",
    expandedIds: expanded.value, "onUpdate:expandedIds": (value: string[]) => { expanded.value = value; },
    selectedIds: selected.value, "onUpdate:selectedIds": (value: string[]) => { selected.value = value; },
  }),
  h("button", { type: "button", onClick: () => { expanded.value = []; } }, "Collapse branch"),
  h("button", { type: "button" }, "After tree"),
]) }).mount("#app");
