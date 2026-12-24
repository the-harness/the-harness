import { Tree, type TreeNode } from "@harness/ui-components-tree";
import { createApp, h, ref } from "vue";
import "../src/style.css";
import "virtual:uno.css";

const params = new URLSearchParams(location.search);
const nodes = ref<TreeNode[]>([
  {
    id: "src", label: "src", children: [
      {
        id: "ui", label: "ui", children: [
          { id: "index", label: "index.ts" },
          { id: "panel", label: "Tree  Panel.vue", description: "current", actions: [
            { id: "rename", label: "Rename", icon: "i-codicon-edit" },
            { id: "delete", label: "Delete", icon: "i-codicon-trash" },
          ] },
          { id: "test", label: "tree.test.ts", checkbox: { checked: false } },
          ...Array.from({ length: 40 }, (_, i) => ({ id: String(i), label: `File ${i}.ts` })),
        ],
      },
      { id: "readme", label: "README" },
    ],
  },
  { id: "docs", label: "docs", children: [
    { id: "guide", label: "Tree guide" },
    { id: "manual", label: "Navigation" },
  ] },
  { id: "lib", label: "lib", children: [
    { id: "common", label: "common", children: [{ id: "types", label: "types.ts" }] },
  ] },
]);
const tree = ref<InstanceType<typeof Tree>>();
const loaded = ref(!params.has("empty"));
const expanded = ref(["src", "ui", "lib", "common"]);
const selected = ref<string[]>([]);
const opened = ref<string[]>([]);
const drops = ref<string[]>([]);
const height = params.has("auto") ? "auto" : 176;

createApp({
  setup: () => () => h("main", { style: "padding: 24px; width: 340px" }, [
    h("button", "Before"),
    h("div", { class: "host", style: "height: 176px; overflow: auto" }, [
      h(Tree, {
        ref: tree,
        nodes: loaded.value ? nodes.value : [],
        ariaLabel: "Code",
        height,
        expandOnLabel: true,
        compactFolders: true,
        draggable: params.has("drag"),
        stickyScroll: !params.has("no-sticky"),
        stickyScrollMaxItemCount: params.has("one-sticky") ? 1 : undefined,
        indent: params.has("wide") ? 60 : undefined,
        renderIndentGuides: params.has("no-guides") ? "none" : params.has("wide") ? "always" : "onHover",
        expandedIds: expanded.value,
        "onUpdate:expandedIds": (value: string[]) => { expanded.value = value; },
        selectedIds: selected.value,
        "onUpdate:selectedIds": (value: string[]) => { selected.value = value; },
        onDrop: ({ sourceId, targetId, position }) => drops.value.push(`${sourceId}:${targetId}:${position}`),
        onOpen: (node: TreeNode) => opened.value.push(node.id),
        onCheck: (node: TreeNode, checked: boolean) => { node.checkbox!.checked = checked; },
      }),
    ]),
    h("button", { onClick: () => tree.value?.focus("lib") }, "Focus path"),
    h("button", { onClick: () => { selected.value = ["lib"]; } }, "Select path"),
    h("button", { onClick: () => { nodes.value = nodes.value.slice(); } }, "Refresh"),
    h("button", { onClick: () => { loaded.value = true; } }, "Load"),
    h("button", { onClick: () => tree.value?.collapseAll() }, "Collapse all"),
    h("output", { id: "selected" }, selected.value.join(",")),
    h("output", { id: "drops" }, drops.value.join(",")),
    h("output", { id: "opened" }, opened.value.join(",")),
  ]),
}).mount("#app");
