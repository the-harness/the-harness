/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView
 * Adaptation: Tree node, row, action, decoration, and context-menu anchor types.
 */

export interface TreeAction {
  id: string;
  label: string;
  icon: string;
  disabled?: boolean;
}

export interface TreeDecoration {
  badge?: string;
  badgeColor?: string;
  /** A CSS color value, such as `var(--modified)`. */
  color?: string;
  tooltip?: string;
  strikethrough?: boolean;
  faded?: boolean;
}

export interface TreeCheckbox {
  checked: boolean;
  tooltip?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

export interface TreeNode {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  ariaLabel?: string;
  role?: string;
  kind?: "group" | "item";
  disabled?: boolean;
  expandOnLabel?: boolean; // Override label expansion for this branch.
  alignIconWithTwistie?: boolean;
  checkbox?: TreeCheckbox;
  actions?: readonly TreeAction[];
  decoration?: TreeDecoration;
  hasChildren?: boolean;
  loading?: boolean;
  children?: readonly TreeNode[];
}

export type TreeMatch = { start: number; end: number };

export interface TreeRow {
  node: TreeNode;
  depth: number;
  parent?: string;
  ancestors: string[];
  position: number;
  setSize: number;
  compressedNodes?: readonly TreeNode[];
}

export type ContextMenuAnchor = MouseEvent | HTMLElement | null | undefined;
