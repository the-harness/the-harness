import { describe, expect, it, vi } from "vite-plus/test";
import { ref, type ModelRef } from "vue";
import { useTree } from "../../packages/ui-components-tree/src/useTree.ts";
import type { TreeNode } from "../../packages/ui-components-tree/src/types.ts";

function modelRef<T>(initial: T): ModelRef<T> {
  return ref(initial) as unknown as ModelRef<T>;
}

describe("useTree", () => {
  it("compresses single-child folder chains when compactFolders is enabled without compressing groups", () => {
    const nodes: TreeNode[] = [
      {
        id: "group-changes",
        kind: "group",
        label: "Changes",
        children: [
          {
            id: "src",
            label: "src",
            children: [
              {
                id: "src/components",
                label: "components",
                children: [
                  { id: "src/components/Tree.vue", label: "Tree.vue" },
                ],
              },
            ],
          },
        ],
      },
    ];
    const expanded = modelRef(["group-changes", "src/components"]);
    const selected = modelRef<string[]>([]);
    const { rows } = useTree(
      { nodes, multiple: false, expandOnLabel: false, compactFolders: true },
      expanded,
      selected,
      ref(undefined),
      vi.fn(),
      vi.fn(),
    );

    expect(rows.value.map((r) => r.node.id)).toEqual([
      "group-changes",
      "src/components",
      "src/components/Tree.vue",
    ]);
    expect(rows.value[1]?.compressedNodes?.map((n) => n.label)).toEqual(["src", "components"]);
    expect(rows.value[2]?.parent).toBe("src/components");
    expect(rows.value[2]?.depth).toBe(3);
  });

  it("emits onOpen on leaf click and Enter, skipping disabled nodes", () => {
    const nodes: TreeNode[] = [
      {
        id: "group",
        kind: "group",
        label: "Changes",
        children: [
          { id: "a.ts", label: "a.ts" },
          { id: "b.ts", label: "b.ts", disabled: true },
        ],
      },
    ];
    const expanded = modelRef(["group"]);
    const selected = modelRef<string[]>([]);
    const onOpen = vi.fn();
    const { rows, click, keydown, focus } = useTree(
      { nodes, multiple: false, expandOnLabel: false },
      expanded,
      selected,
      ref(undefined),
      vi.fn(),
      vi.fn(),
      onOpen,
    );

    const mouseEvent = { detail: 1, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false } as MouseEvent;
    click(rows.value[1]!, mouseEvent, false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenLastCalledWith(rows.value[1]!.node, mouseEvent);

    click(rows.value[2]!, mouseEvent, false);
    expect(onOpen).toHaveBeenCalledTimes(1);

    focus("a.ts");
    const keyEvent = {
      key: "Enter",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      keyCode: 13,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    keydown(keyEvent, 0, 200, vi.fn());
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenLastCalledWith(rows.value[1]!.node, keyEvent);
  });

  it("navigates into compressed child rows with ArrowRight and back with ArrowLeft", () => {
    const nodes: TreeNode[] = [
      {
        id: "a",
        label: "a",
        children: [
          {
            id: "a/b",
            label: "b",
            children: [{ id: "a/b/c.ts", label: "c.ts" }],
          },
        ],
      },
    ];
    const expanded = modelRef<string[]>([]);
    const selected = modelRef<string[]>([]);
    const { focused, focus, keydown } = useTree(
      { nodes, multiple: false, expandOnLabel: false, compactFolders: true },
      expanded,
      selected,
      ref(undefined),
      vi.fn(),
      vi.fn(),
    );

    const makeKey = (key: string) =>
      ({
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        keyCode: 0,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      }) as unknown as KeyboardEvent;

    focus("a/b");
    keydown(makeKey("ArrowRight"), 0, 200, vi.fn());
    expect(expanded.value).toEqual(["a/b"]);

    keydown(makeKey("ArrowRight"), 0, 200, vi.fn());
    expect(focused.value).toBe("a/b/c.ts");

    keydown(makeKey("ArrowLeft"), 0, 200, vi.fn());
    expect(focused.value).toBe("a/b");
  });
});
