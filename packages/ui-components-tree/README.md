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
  multiple?: boolean;
  expandOnLabel?: boolean;
  compactFolders?: boolean; // Compresses single-child branch chains into one row.
  draggable?: boolean;
  expandedIds?: string[];
  selectedIds?: string[];
}>;

// Optional row slots for replacing the default label, actions, or trailing indicator.
type TreeSlots = {
  icon?: (props: { node: TreeNode; expanded: boolean }) => unknown;
  label?: (props: { node: TreeNode; compressedNodes?: readonly TreeNode[] }) => unknown;
  actions?: (props: { node: TreeNode }) => unknown;
  trailing?: (props: { node: TreeNode }) => unknown;
};

// Public method on a mounted Tree. An ID also reveals and focuses its row.
function focus(id?: string): void;
// Scrolls a visible row into the rendered window without moving focus.
function reveal(id: string): void;
// Collapses all expanded nodes and clears selection/focus.
function collapseAll(): void;
```
