/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView, List
 * Adaptation: Selection, focus and navigation operate on visible rows, independently of DOM mounting.
 */
import { computed, onBeforeUnmount, ref, watch, type ModelRef, type Ref } from "vue";
import { isBranch, rowHeight, rowLabel } from "./internal/row.ts";
import { hasSelectionModifier, treeKey } from "./internal/keyboard.ts";
import { useTreeFind } from "./internal/useTreeFind.ts";
import { indexNodes, visibleRows } from "./internal/rows.ts";
import type { TreeNode, TreeRow } from "./types.ts";

export function useTree(
  props: {
    nodes: readonly TreeNode[];
    multiple: boolean;
    expandOnLabel: boolean;
    compactFolders?: boolean;
  },
  expanded: ModelRef<string[]>,
  selected: ModelRef<string[]>,
  element: Ref<HTMLElement | undefined>,
  reveal: (index: number) => void,
  onFocus: (id: string | undefined) => void,
  onOpen?: (node: TreeNode, event: MouseEvent | KeyboardEvent) => void,
) {
  const focused = ref<string>();
  let anchor: string | undefined;
  let beforeFind: string | undefined;
  let typed = "";
  let typingTimer: ReturnType<typeof setTimeout>;
  const all = computed(() => indexNodes(props.nodes));
  const { find, result, included, expandedSet, setTemporaryExpansion } = useTreeFind(props, expanded);
  const visible = computed(() =>
    visibleRows(props.nodes, expandedSet.value, props.compactFolders, included.value),
  );
  const rows = computed(() => visible.value.rows);
  const indexOf = (id?: string) => id === undefined ? -1 : visible.value.indices.get(id) ?? -1;
  const rowFor = (id?: string) => rows.value[indexOf(id)];
  const selectedSet = computed(() => new Set(selected.value.map((id) => rowFor(id)?.node.id ?? id)));
  const activeGuides = computed(() => {
    const guides = new Set<string>();
    for (const id of [...selectedSet.value, focused.value]) {
      const row = rowFor(id);
      if (!row) continue;
      if (row.node.children?.length && expandedSet.value.has(row.node.id)) guides.add(row.node.id);
      else if (row.parent !== undefined) guides.add(row.parent);
    }
    return guides;
  });

  function focus(id?: string, scroll = false) {
    let row = rowFor(id);
    if (!row && id !== undefined) {
      const parent = all.value.get(id)?.ancestors.findLast((ancestor) => indexOf(ancestor) >= 0);
      row = rowFor(parent);
      if (!row) return;
    }
    const next = row?.node.id;
    anchor = next;
    if (focused.value !== next) {
      focused.value = next;
      onFocus(next);
    }
    if (scroll && row) reveal(indexOf(next));
  }

  function toggle(row: TreeRow, recursive = false, force?: boolean) {
    if (!isBranch(row.node)) return false;
    const value = force ?? !expandedSet.value.has(row.node.id);
    const changed = expandedSet.value.has(row.node.id) !== value;
    if (!changed && !recursive) return false;
    const next = new Set(expanded.value);
    function apply(node: TreeNode) {
      if (!isBranch(node)) return;
      if (!setTemporaryExpansion(node.id, value)) {
        if (value) next.add(node.id);
        else next.delete(node.id);
      }
      if (recursive) node.children?.forEach(apply);
    }
    apply(row.node);
    if (next.size !== expanded.value.length) expanded.value = [...next];
    return changed;
  }

  function extendSelection(id: string, keyboard: boolean) {
    const start = anchor ?? focused.value ?? id;
    const a = indexOf(start);
    const b = indexOf(id);
    const previous = selectedSet.value;
    const keep = new Set<string>();
    if (!keyboard || previous.has(start)) {
      // Replace only the contiguous range around the anchor, retaining disjoint selections.
      let first = a, last = a;
      while (first > 0 && previous.has(rows.value[first - 1].node.id)) first--;
      while (last + 1 < rows.value.length && previous.has(rows.value[last + 1].node.id)) last++;
      for (const key of previous) {
        const index = indexOf(key);
        if (index < first || index > last) keep.add(key);
      }
    }
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) keep.add(rows.value[i].node.id);
    selected.value = [...keep];
    focus(id, keyboard);
    anchor = start;
  }

  function toggleSelection(id: string) {
    const next = new Set(selectedSet.value);
    if (!next.delete(id)) next.add(id);
    selected.value = [...next];
    focus(id);
  }

  function selectAll() {
    const first = focused.value !== undefined && !selectedSet.value.has(focused.value)
      ? focused.value : selectedSet.value.values().next().value;
    const parent = rowFor(first)?.parent;
    const start = indexOf(parent);
    const depth = rows.value[start]?.depth ?? 0;
    const ids: string[] = [];
    for (let i = start + 1; i < rows.value.length && rows.value[i].depth > depth; i++) {
      ids.push(rows.value[i].node.id);
    }
    if (parent !== undefined && ids.length === selectedSet.value.size) ids.unshift(parent);
    selected.value = ids;
  }

  function resetTypeahead() {
    typed = "";
    clearTimeout(typingTimer);
  }

  function typeahead(key: string, index: number) {
    const character = key.toLocaleLowerCase();
    const cycling = typed.length > 0 && [...typed].every((value) => value === character);
    const delta = index < 0 || (typed && !cycling) ? 0 : 1;
    typed = cycling ? character : typed + character;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(resetTypeahead, 800);
    for (let i = 0; i < rows.value.length; i++) {
      const candidate = rows.value[(Math.max(0, index) + i + delta) % rows.value.length];
      const label = rowLabel(candidate).toLocaleLowerCase();
      if (typed.length > 1 ? label.includes(typed) : label.startsWith(typed)) {
        focus(candidate.node.id, true);
        break;
      }
    }
  }

  function select(id: string) {
    focus(id);
    selected.value = [id];
  }

  function activate(row: TreeRow, event: KeyboardEvent | MouseEvent) {
    select(row.node.id);
    if (!row.node.disabled) onOpen?.(row.node, event);
  }

  function click(row: TreeRow, event: MouseEvent, twistie: boolean) {
    resetTypeahead();
    const id = row.node.id;
    if (props.multiple && event.shiftKey) return extendSelection(id, false);
    if (props.multiple && hasSelectionModifier(event)) {
      return toggleSelection(id);
    }
    const expandOnLabel = row.node.expandOnLabel ?? props.expandOnLabel;
    if (isBranch(row.node) && (twistie || (expandOnLabel ? event.detail < 2 : event.detail === 2))) {
      // A host can keep focus in its editor when the user clicks a twistie.
      if (!twistie || element.value?.matches(":focus-within")) focus(id);
      toggle(row, event.altKey);
      if (twistie) return;
    }
    activate(row, event);
  }

  function blank() {
    resetTypeahead();
    beforeFind = undefined;
    focus();
    selected.value = [];
  }

  function keydown(
    event: KeyboardEvent,
    scrollTop: number,
    height: number,
    setScroll: (top: number) => void,
    stickyHeight = 0,
  ) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const key = treeKey(event, props.multiple);
    if (!key || key.length !== 1 || key === " ") resetTypeahead();
    if (!key) return;
    const index = indexOf(focused.value);
    const row = rows.value[index];
    const targetAt = (start: number, step: number) => {
      const matches = result.value?.matches;
      if (!matches || matches.size <= 1 || event.altKey) return rows.value[start];
      for (let i = start; rows.value[i]; i += step) {
        if (matches.has(rows.value[i].node.id)) return rows.value[i];
      }
    };
    const navigate = (target: TreeRow | undefined) => {
      if (!target) return;
      if (props.multiple && event.shiftKey) extendSelection(target.node.id, true);
      else focus(target.node.id, true);
    };

    switch (key) {
      case "ArrowDown":
      case "ArrowUp": {
        const step = key === "ArrowDown" ? 1 : -1;
        navigate(targetAt(index < 0 ? 0 : index + step, step));
        break;
      }
      case "Home":
      case "End":
        navigate(key === "Home" ? targetAt(0, 1) : targetAt(rows.value.length - 1, -1));
        break;
      case "ArrowLeft":
        if (row && !toggle(row, false, false)) navigate(rowFor(row.parent));
        break;
      case "ArrowRight":
        if (row && !toggle(row, false, true) && rows.value[index + 1]?.parent === row.node.id)
          navigate(rows.value[index + 1]);
        break;
      case " ":
        if (row && !toggle(row, event.altKey)) activate(row, event);
        break;
      case "Enter":
        if (!row || event.shiftKey) return;
        if (row.node.expandOnLabel ?? props.expandOnLabel) toggle(row);
        activate(row, event);
        break;
      case "Escape":
        if (!row && !selected.value.length) return;
        if (selected.value.length <= 1) focus();
        selected.value = [];
        anchor = undefined;
        break;
      case "SelectAll":
        selectAll();
        break;
      case "ToggleSelection":
        if (row) toggleSelection(row.node.id);
        break;
      case "CollapseAll":
        for (const id of result.value?.parents ?? []) setTemporaryExpansion(id, false);
        expanded.value = [];
        break;
      case "ScrollUp":
      case "ScrollDown":
        if (key === "ScrollUp" ? scrollTop <= 0 : scrollTop + height >= rows.value.length * rowHeight)
          return;
        setScroll(scrollTop + (key === "ScrollUp" ? -10 : 10));
        break;
      case "PageDown":
      case "PageUp": {
        const down = key === "PageDown";
        const edge = (top: number) => Math.min(rows.value.length - 1, down
          ? Math.max(0, Math.floor((top + height) / rowHeight) - 1) : Math.ceil((top + (top > 0 ? stickyHeight : 0)) / rowHeight));
        let top = scrollTop;
        if (index >= 0 && (down ? index >= edge(top) : index <= edge(top))) {
          top = Math.max(0, Math.min(rows.value.length * rowHeight - height, top + (down ? height : -height)));
          setScroll(top);
        }
        navigate(targetAt(edge(top), down ? -1 : 1) ?? rows.value[edge(top)]);
        break;
      }
      default:
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
        typeahead(event.key, index);
    }
    event.preventDefault();
    event.stopPropagation();
  }

  watch(all, (map) => {
    if (selected.value.some((id) => !map.has(id)))
      selected.value = selected.value.filter((id) => map.has(id));
    if (expanded.value.some((id) => !map.has(id)))
      expanded.value = expanded.value.filter((id) => map.has(id));
  });
  watch(visible, ({ rows, indices }, previous) => {
    anchor = rowFor(anchor)?.node.id;
    const id = focused.value;
    if (id === undefined) return;
    const index = indices.get(id);
    const oldIndex = previous.indices.get(id) ?? 0;
    const active = element.value?.matches(":focus") ?? false;
    if (index !== undefined && rows[index].node.id === id) {
      if (active && index !== oldIndex) reveal(index);
      return;
    }
    const ancestor = all.value.get(id)?.ancestors.findLast((id) => indices.has(id));
    const fallback = rows[Math.min(oldIndex, rows.length - 1)];
    focus(index !== undefined ? id : ancestor ?? fallback?.node.id, active);
  });
  watch(() => find.open, (open) => {
    if (open) beforeFind = focused.value;
    else if (focused.value === undefined && beforeFind !== undefined) focus(beforeFind, true);
  });
  watch(() => [find.pattern, find.filter, find.fuzzy], () => {
    const search = result.value;
    if (!search?.matches.size) return;
    const start = Math.max(0, indexOf(focused.value));
    for (let i = 0; i < rows.value.length; i++) {
      const row = rows.value[(start + i) % rows.value.length];
      if (search.matches.has(row.node.id)) {
        focus(row.node.id, true);
        return;
      }
    }
  }, { flush: "post" });
  onBeforeUnmount(resetTypeahead);
  return {
    find, result, rows, all, focused, expandedSet, selectedSet, activeGuides, indexOf,
    focus, select, toggle, click, blank, keydown, resetTypeahead,
  };
}
