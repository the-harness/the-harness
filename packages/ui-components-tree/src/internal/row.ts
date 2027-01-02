/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView, IconLabel
 * Adaptation: Shared dimensions and row semantics for rendering and navigation.
 */
import type { TreeNode, TreeRow } from "../types.ts";

export const rowHeight = 22;

export function isBranch(node: TreeNode): boolean {
  return !!(node.hasChildren || node.children?.length);
}

export function rowLabel(row: TreeRow): string {
  return row.compressedNodes?.map((node) => node.label).join("/") ?? row.node.label;
}
