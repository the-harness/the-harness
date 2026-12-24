```ts
interface TreeAction {
  id: string;
  label: string;
  icon: string;
  disabled?: boolean;
}

interface TreeDecoration {
  badge?: string;
  badgeColor?: string; // Independent badge CSS color
  color?: string;
  tooltip?: string;
  strikethrough?: boolean;
  faded?: boolean;
}

interface TreeCheckbox {
  checked: boolean;
  tooltip?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

interface TreeNode {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  ariaLabel?: string;
  role?: string;
  kind?: "group" | "item";
  disabled?: boolean;
  expandOnLabel?: boolean; // Override label expansion for this branch.
  alignIconWithTwistie?: boolean; // Place a leaf icon or checkbox in the twistie column.
  checkbox?: TreeCheckbox;
  actions?: readonly TreeAction[];
  decoration?: TreeDecoration;
  hasChildren?: boolean; // Marks a branch node whose children are loaded lazily when expanded.
  loading?: boolean; // Replaces the twistie with a spinner while children are loading.
  children?: readonly TreeNode[];
}

const Tree: Component<{
  nodes: readonly TreeNode[];
  ariaLabel?: string;
  height?: number | "auto"; // Number for fixed virtualized height, "auto" for content height, omitted to fill container.
  stickyScroll?: boolean; // Pin the current path while scrolling (default true).
  stickyScrollMaxItemCount?: number; // Up to 7 ancestors by default, limited to 40% of the viewport.
  indent?: number; // Child indent in pixels (4–40, default 8). The root inset stays at 8px.
  renderIndentGuides?: "none" | "onHover" | "always"; // Defaults to onHover, keeping active guides visible.
  multiple?: boolean;
  expandOnLabel?: boolean;
  compactFolders?: boolean; // Compresses single-child branch chains into one row.
  draggable?: boolean;
  expandedIds?: string[];
  selectedIds?: string[];
  onFocusBoundary?: (edge: "first" | "last") => void; // A plain Up/Down key tried to leave the tree.
}>;

type TreeMatch = { start: number; end: number }; // Half-open range in the displayed label.
const TreeLabel: Component<{ label: string; matches?: readonly TreeMatch[] }>;

// Optional row slots for replacing the default label, actions, or trailing indicator.
type TreeSlots = {
  icon?: (props: { node: TreeNode; expanded: boolean }) => unknown;
  label?: (props: { node: TreeNode; compressedNodes?: readonly TreeNode[]; matches?: readonly TreeMatch[] }) => unknown;
  actions?: (props: { node: TreeNode }) => unknown;
  trailing?: (props: { node: TreeNode }) => unknown;
};

// Public method on a mounted Tree. An ID also reveals and focuses its row.
function focus(id?: string): void;
// Focus the first or last visible row, including rows outside the rendered window.
function focusEdge(edge: "first" | "last"): void;
// Scrolls a visible row into the rendered window without moving focus.
function reveal(id: string): void;
// Clear a filter before editing or revealing a hidden item, without taking keyboard focus.
function closeFind(): void;
// Collapses all expanded nodes and clears selection/focus.
function collapseAll(): void;
```
