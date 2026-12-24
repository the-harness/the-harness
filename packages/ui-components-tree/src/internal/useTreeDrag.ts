/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView, List
 * Adaptation: Internal row moves with before, inside and after drop zones.
 */
import { shallowRef } from "vue";
import type { TreeRow } from "../types.ts";
import type { useTree } from "../useTree.ts";

type Position = "before" | "after" | "inside";
export type TreeDrop = { sourceId: string; targetId: string; position: Position };

export function useTreeDrag(
  props: { draggable: boolean },
  tree: ReturnType<typeof useTree>,
  drop: (payload: TreeDrop) => void,
) {
  let sourceId: string | undefined;
  const dropTarget = shallowRef<TreeDrop>();

  function end() {
    sourceId = undefined;
    dropTarget.value = undefined;
  }

  function start(row: TreeRow, event: DragEvent) {
    end();
    if (!props.draggable || row.node.disabled || event.defaultPrevented) return;
    sourceId = row.node.id;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", sourceId);
    }
  }

  function canDrop(source: string, row: TreeRow) {
    const from = tree.indexOf(source);
    const to = tree.indexOf(row.node.id);
    return props.draggable && from >= 0 && to >= 0 && from !== to &&
      !tree.all.value.get(row.node.id)?.ancestors.includes(source);
  }

  function over(row: TreeRow, event: DragEvent) {
    if (sourceId === undefined || !canDrop(sourceId, row)) {
      dropTarget.value = undefined;
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    const { top, height } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = (event.clientY - top) / height;
    const folder = row.node.hasChildren || row.node.children !== undefined;
    const position = folder && ratio > 0.25 && ratio < 0.75 ? "inside" : ratio < 0.5 ? "before" : "after";
    if (dropTarget.value?.targetId !== row.node.id || dropTarget.value.position !== position) {
      dropTarget.value = { sourceId, targetId: row.node.id, position };
    }
  }

  function leave(id: string, event: DragEvent) {
    if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return;
    if (dropTarget.value?.targetId === id) dropTarget.value = undefined;
  }

  function finish(row: TreeRow, event: DragEvent) {
    const target = dropTarget.value;
    end();
    if (!target || target.targetId !== row.node.id || !canDrop(target.sourceId, row)) return;
    event.preventDefault();
    drop(target);
  }

  return { dropTarget, start, over, leave, finish, end };
}
