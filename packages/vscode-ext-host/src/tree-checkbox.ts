import type { TreeItem, TreeItemCheckboxState } from "@harness/vscode-types";

export interface TreeCheckboxChange {
  readonly id: string;
  readonly state: TreeItemCheckboxState;
}

export type TreeCheckboxItem = Pick<TreeItem, "checkboxState">;

export function readTreeCheckboxState(item?: TreeCheckboxItem): TreeItemCheckboxState | undefined {
  const checkbox = item?.checkboxState;
  const state = checkbox && typeof checkbox === "object" ? checkbox.state : checkbox;
  return state === 0 || state === 1 ? state : undefined;
}

export function writeTreeCheckboxState(item: TreeCheckboxItem, state: TreeItemCheckboxState): boolean {
  const previous = readTreeCheckboxState(item);
  if (previous === undefined || previous === state) return false;
  const checkbox = item.checkboxState;
  item.checkboxState = typeof checkbox === "object" ? { ...checkbox, state } : state;
  return true;
}
