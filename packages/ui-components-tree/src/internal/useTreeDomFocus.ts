/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView, List, ActionBar
 * Adaptation: One DOM row per item, including keyboard navigation within sticky ancestors.
 * See StickyScrollFocus in VS Code b0cde0ca5a61c7980ff9045ddd201ce968410e85, abstractTree.ts.
 */
import { computed, onBeforeUpdate, onUpdated, watch, type Ref } from "vue";
import type { useTree } from "../useTree.ts";

export function useTreeDomFocus(
  element: Ref<HTMLElement | undefined>,
  tree: ReturnType<typeof useTree>,
  rowId: (id: string) => string,
  sticky: Readonly<Ref<ReadonlyMap<string, number>>>,
) {
  const { focused, selectedSet, rows, indexOf } = tree;
  const rowElement = (id: string) =>
    element.value?.querySelector<HTMLElement>(`#${CSS.escape(rowId(id))}`);

  function focus(id?: string) {
    if (id !== undefined) tree.focus(id, true);
    element.value?.focus({ preventScroll: true });
  }

  let keepScroll = false;
  function focusContainer() {
    keepScroll = true;
    element.value?.focus({ preventScroll: true });
    keepScroll = false;
  }
  function onMouseDown(event: MouseEvent) {
    const control = (event.target as Element).closest(
      "button, input, textarea, select, a[href], [contenteditable], [tabindex]",
    );
    if (control?.matches(".vc-tree-viewport, .vc-tree-row.sticky")) {
      if (!(event.target as Element).closest('[draggable="true"]')) event.preventDefault();
    } else if (control && control !== element.value) return;
    focusContainer();
  }
  function focusInitialRow() {
    if (keepScroll) return;
    if (indexOf(focused.value) >= 0) {
      tree.focus(focused.value, true);
      return;
    }
    const selected = rows.value.find((row) => selectedSet.value.has(row.node.id));
    tree.focus(selected?.node.id ?? rows.value[0]?.node.id, true);
  }
  watch(() => rows.value.length, (count, previous) => {
    if (count && !previous && focused.value === undefined && element.value?.matches(":focus")) {
      focusInitialRow();
    }
  });

  function tabToControl() {
    const row = focused.value !== undefined && rowElement(focused.value);
    if (!row) return false;
    const controls = row.querySelectorAll<HTMLElement>('[tabindex="0"]:not(:disabled)');
    for (const control of controls) {
      if (!control.getClientRects().length || getComputedStyle(control).visibility === "hidden") continue;
      control.focus();
      return true;
    }
    return false;
  }

  // A pinned row can outlive its focus when paging or scrolling past a branch.
  let previousControl: HTMLElement | undefined;
  onBeforeUpdate(() => {
    const active = document.activeElement;
    previousControl = active instanceof HTMLElement && element.value?.contains(active) &&
      active.closest(".actions, .vc-tree-checkbox, .vc-tree-row.sticky") ? active : undefined;
  });
  onUpdated(() => {
    if (!previousControl) return;
    const active = document.activeElement;
    if (active === document.body) return focusContainer();
    if (active !== previousControl || !active.matches(".vc-tree-row")) return;
    if (!active.matches(".sticky") || previousControl.dataset.id !== focused.value) {
      focusContainer();
    }
  });

  const stickyTabStop = computed(() =>
    focused.value !== undefined && sticky.value.has(focused.value)
      ? focused.value : sticky.value.keys().next().value,
  );
  function moveStickyFocus(id: string, key: string) {
    const path = [...sticky.value.keys()];
    const index = path.indexOf(id);
    if (index < 0) return false;
    if (key === "ArrowUp") {
      rowElement(path[Math.max(0, index - 1)])?.focus({ preventScroll: true });
    } else if (key === "ArrowDown" || key === "ArrowRight") {
      const next = path[index + 1];
      if (next !== undefined) rowElement(next)?.focus({ preventScroll: true });
      else focus(rows.value[indexOf(id) + 1]?.node.id);
    } else if (key === "Enter" || key === " " || key === "ArrowLeft") {
      focus(id);
      if (key === "ArrowLeft") tree.toggle(rows.value[indexOf(id)], false, false);
      if (key === "Enter") tree.select(id);
    } else {
      return false;
    }
    return true;
  }

  return { focus, focusContainer, focusInitialRow, onMouseDown, rowElement, tabToControl, stickyTabStop, moveStickyFocus };
}
