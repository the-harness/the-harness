/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView
 * Adaptation: Map every part of a compact folder path to one visible row.
 */
import type { TreeNode, TreeRow } from "../types.ts";
import { isBranch } from "./row.ts";

function rowOf(node: TreeNode, ancestors: string[], index: number, setSize: number): TreeRow {
  return {
    node, ancestors, parent: ancestors.at(-1), depth: ancestors.length + 1,
    position: index + 1, setSize,
  };
}

export function indexNodes(nodes: readonly TreeNode[]) {
  const all = new Map<string, TreeRow>();
  function visit(nodes: readonly TreeNode[], ancestors: string[]) {
    nodes.forEach((node, i) => {
      all.set(node.id, rowOf(node, ancestors, i, nodes.length));
      if (node.children?.length) visit(node.children, [...ancestors, node.id]);
    });
  }
  visit(nodes, []);
  return all;
}

function compactChild(node: TreeNode) {
  const child = node.children?.length === 1 ? node.children[0] : undefined;
  if (node.kind === "group" || !child || child.kind === "group" || !isBranch(child)) return;
  return child;
}

export function visibleRows(
  nodes: readonly TreeNode[],
  expanded: ReadonlySet<string> | undefined,
  compact = false,
  included?: ReadonlySet<string>,
) {
  const rows: TreeRow[] = [];
  const indices = new Map<string, number>();
  function visit(nodes: readonly TreeNode[], ancestors: string[]) {
    if (included) nodes = nodes.filter((node) => included.has(node.id));
    nodes.forEach((node, i) => {
      indices.set(node.id, rows.length);
      let compressedNodes: TreeNode[] | undefined;
      if (compact) {
        for (let child = compactChild(node); child; child = compactChild(node)) {
          (compressedNodes ??= [node]).push(child);
          indices.set(child.id, rows.length);
          node = child;
        }
      }
      const row = rowOf(node, ancestors, i, nodes.length);
      if (compressedNodes) row.compressedNodes = compressedNodes;
      rows.push(row);
      if (node.children?.length && (!expanded || expanded.has(node.id))) {
        visit(node.children, [...ancestors, node.id]);
      }
    });
  }
  visit(nodes, []);
  return { rows, indices };
}
