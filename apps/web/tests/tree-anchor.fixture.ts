import { TreeView, type TreeNode } from "@harness/ui-tree-view";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const nodes = ref<TreeNode[]>(["Alpha", "Beta", "Gamma", "Delta"].map((label) => ({ id: label, label })));
const selected = ref<string[]>([]);
const focused = ref<string>();
createApp({
  setup: () => () => h("main", { style: "padding: 16px; width: 360px; max-width: 100%" }, [
    h("h1", { style: "font-size: 14px" }, "Project files"),
    h(TreeView, {
      nodes: nodes.value,
      height: 132,
      ariaLabel: "Project files",
      selectedIds: selected.value,
      "onUpdate:selectedIds": (ids: string[]) => { selected.value = ids; },
      onFocusChange: (id: string | undefined) => { focused.value = id; },
    }),
    h("button", { onClick: () => { nodes.value = nodes.value.filter(({ id }) => id !== focused.value); } }, "Remove focused file"),
    h("output", { "aria-label": "Selected files", style: "display: block; margin-top: 12px" }, selected.value.join(", ")),
  ]),
}).mount("#app");
