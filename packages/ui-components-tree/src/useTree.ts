/* UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; component: TreeView. Adaptation: visible range anchors and typeahead from an unfocused tree. */
import { computed, onBeforeUnmount, ref, watch, type ModelRef, type Ref } from "vue";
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
  _element: Ref<HTMLElement | undefined>,
  reveal: (index: number) => void,
  onFocus: (id: string | undefined) => void,
  onOpen?: (node: TreeNode, event: MouseEvent | KeyboardEvent) => void,
) {
  const focused = ref<string>();
  let anchor: string | undefined;
  let typed = "";
  let typingTimer: ReturnType<typeof setTimeout>;
  const all = computed(() => {
    const map = new Map<string, TreeRow>();
    function visit(nodes: readonly TreeNode[], ancestors: string[]) {
      nodes.forEach((node, position) => {
        map.set(node.id, {
          node,
          depth: ancestors.length + 1,
          ancestors,
          parent: ancestors.at(-1),
          position: position + 1,
          setSize: nodes.length,
        });
        if (node.children) visit(node.children, [...ancestors, node.id]);
      });
    }
    visit(props.nodes, []);
    return map;
  });
  const expandedSet = computed(() => new Set(expanded.value));
  const isBranch = (node: TreeNode) => Boolean(node.hasChildren || node.children?.length);
  const canCompress = (node: TreeNode): node is TreeNode & { children: readonly [TreeNode] } =>
    Boolean(
      props.compactFolders &&
        node.kind !== "group" &&
        node.children?.length === 1 &&
        node.children[0].kind !== "group" &&
        isBranch(node.children[0]),
    );
  const rows = computed(() => {
    const visible: TreeRow[] = [];
    const exp = expandedSet.value;
    function collect(nodes: readonly TreeNode[], ancestors: string[]) {
      nodes.forEach((node, position) => {
        const compressed: TreeNode[] = [node];
        let current = node;
        while (canCompress(current)) {
          current = current.children[0];
          compressed.push(current);
        }
        visible.push({
          node: current,
          depth: ancestors.length + 1,
          ancestors,
          parent: ancestors.at(-1),
          position: position + 1,
          setSize: nodes.length,
          compressedNodes: compressed.length > 1 ? compressed : undefined,
        });
        if (current.children?.length && exp.has(current.id)) {
          collect(current.children, [...ancestors, current.id]);
        }
      });
    }
    collect(props.nodes, []);
    return visible;
  });
  const activeGuides = computed(() => {
    const guides = new Set<string>();
    for (const id of [...selected.value, focused.value]) {
      const row = id ? all.value.get(id) : undefined;
      if (!row) continue;
      if (row.node.children?.length && expandedSet.value.has(id!)) guides.add(id!);
      else if (row.parent) guides.add(row.parent);
    }
    return guides;
  });

  function focus(id?: string, scroll = false) {
    if (focused.value !== id) {
      focused.value = id;
      onFocus(id);
    }
    if (scroll && id) reveal(rows.value.findIndex((row) => row.node.id === id));
  }
  function toggle(row: TreeRow, recursive = false, force?: boolean) {
    if (!isBranch(row.node)) return false;
    const value = force ?? !expandedSet.value.has(row.node.id);
    const next = new Set(expanded.value);
    const changed = next.has(row.node.id) !== value;
    function apply(node: TreeNode) {
      if (!isBranch(node)) return;
      if (value) next.add(node.id);
      else next.delete(node.id);
      if (recursive && node.children) node.children.forEach(apply);
    }
    apply(row.node);
    expanded.value = [...next];
    return changed;
  }
  function singleModifier(event: MouseEvent | KeyboardEvent) {
    return /Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
  }
  function resetTypeahead() {
    typed = "";
    clearTimeout(typingTimer);
  }
  function click(row: TreeRow, event: MouseEvent, twistie: boolean) {
    resetTypeahead();
    const id = row.node.id;
    if (props.multiple && event.shiftKey) {
      anchor ??= focused.value ?? id;
      const ids = rows.value.map((row) => row.node.id);
      const a = Math.max(0, ids.indexOf(anchor));
      const b = ids.indexOf(id);
      // Replace only the contiguous selection around the anchor, keeping disjoint selections.
      const previous = new Set([...selected.value, anchor]);
      let first = a,
        last = a;
      while (first > 0 && previous.has(ids[first - 1])) first--;
      while (last + 1 < ids.length && previous.has(ids[last + 1])) last++;
      const keep = selected.value.filter((key) => !ids.slice(first, last + 1).includes(key));
      selected.value = [...new Set([...keep, ...ids.slice(Math.min(a, b), Math.max(a, b) + 1)])];
      focus(id);
      return;
    }
    if (props.multiple && singleModifier(event)) {
      focus(id);
      anchor = id;
      selected.value = selected.value.includes(id)
        ? selected.value.filter((key) => key !== id)
        : [...selected.value, id];
      return;
    }
    const expandFromLabel = props.expandOnLabel ? event.detail < 2 : event.detail === 2;
    if (twistie || expandFromLabel) {
      if (isBranch(row.node)) {
        focus(id);
        toggle(row, event.altKey);
        if (twistie) return;
      }
    }
    focus(id);
    anchor = id;
    selected.value = [id];
    if (!twistie && !isBranch(row.node) && !row.node.disabled) {
      onOpen?.(row.node, event);
    }
  }
  function blank() {
    resetTypeahead();
    focus();
    selected.value = [];
    anchor = undefined;
  }

  function keydown(
    event: KeyboardEvent,
    scrollTop: number,
    height: number,
    setScroll: (top: number) => void,
  ) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) resetTypeahead();
    const index = rows.value.findIndex((row) => row.node.id === focused.value);
    const row = rows.value[index];
    const navigate = (id: string) => {
      if (props.multiple && event.shiftKey) {
        anchor ??= focused.value ?? id;
        const ids = rows.value.map((row) => row.node.id);
        const start = Math.max(0, ids.indexOf(anchor));
        const end = ids.indexOf(id);
        selected.value = ids.slice(Math.min(start, end), Math.max(start, end) + 1);
      } else anchor = id;
      focus(id, true);
    };
    let handled = true;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const next = index < 0 ? 0 : index + (event.key === "ArrowDown" ? 1 : -1);
        if (rows.value[next]) navigate(rows.value[next].node.id);
        break;
      }
      case "Home":
      case "End": {
        const edge = event.key === "Home" ? rows.value[0] : rows.value.at(-1);
        if (edge) navigate(edge.node.id);
        break;
      }
      case "ArrowLeft":
        if (row && !toggle(row, false, false) && row.parent) navigate(row.parent);
        break;
      case "ArrowRight":
        if (row && !toggle(row, false, true) && rows.value[index + 1]?.parent === row.node.id)
          navigate(rows.value[index + 1].node.id);
        break;
      case " ":
        if (row) toggle(row, event.altKey);
        break;
      case "Enter":
        selected.value = focused.value ? [focused.value] : [];
        if (row && !row.node.disabled) onOpen?.(row.node, event);
        break;
      case "Escape":
        if (selected.value.length) {
          selected.value = [];
          anchor = undefined;
        } else handled = false;
        break;
      case "PageDown":
      case "PageUp": {
        const down = event.key === "PageDown";
        let top = scrollTop;
        let edge = down ? Math.max(0, Math.floor((top + height) / 22) - 1) : Math.ceil(top / 22);
        if (index === edge || (down ? index > edge : index < edge)) {
          top = Math.max(
            0,
            Math.min(rows.value.length * 22 - height, top + (down ? height : -height)),
          );
          setScroll(top);
          edge = down ? Math.max(0, Math.floor((top + height) / 22) - 1) : Math.ceil(top / 22);
        }
        if (rows.value[edge]) navigate(rows.value[edge].node.id);
        break;
      }
      default:
        if (event.key.toLowerCase() === "a" && singleModifier(event) && props.multiple) {
          selected.value = rows.value.map((row) => row.node.id);
          anchor = undefined;
        } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const character = event.key.toLocaleLowerCase();
          const cycling = typed.length > 0 && [...typed].every((value) => value === character);
          const delta = index < 0 || (typed && !cycling) ? 0 : 1;
          typed = cycling ? character : typed + character;
          clearTimeout(typingTimer);
          typingTimer = setTimeout(() => {
            typed = "";
          }, 800);
          for (let i = 0; i < rows.value.length; i++) {
            const candidate = rows.value[((index < 0 ? 0 : index) + i + delta) % rows.value.length];
            const label = candidate.compressedNodes
              ? candidate.compressedNodes.map((item) => item.label).join("/")
              : candidate.node.label;
            if (label.toLocaleLowerCase().startsWith(typed)) {
              focus(candidate.node.id, true);
              break;
            }
          }
        } else handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  // Data updates preserve stable IDs; removed nodes must not leave dangling ARIA or selection.
  watch(all, (map) => {
    if (anchor && !map.has(anchor)) anchor = undefined;
    if (selected.value.some((id) => !map.has(id)))
      selected.value = selected.value.filter((id) => map.has(id));
    if (expanded.value.some((id) => !map.has(id)))
      expanded.value = expanded.value.filter((id) => map.has(id));
  });
  watch(rows, (visible, previous) => {
    const visibleIds = new Set(visible.map((row) => row.node.id));
    if (anchor && !visibleIds.has(anchor)) anchor = undefined;
    const id = focused.value;
    if (!id || visibleIds.has(id)) return;
    const ancestor = all.value
      .get(id)
      ?.ancestors.toReversed()
      .find((id) => visibleIds.has(id));
    const index = Math.max(
      0,
      previous.findIndex((row) => row.node.id === id),
    );
    focus(ancestor ?? visible[Math.min(index, visible.length - 1)]?.node.id);
  });
  onBeforeUnmount(() => clearTimeout(typingTimer));
  return {
    rows,
    all,
    focused,
    expandedSet,
    activeGuides,
    focus,
    toggle,
    click,
    blank,
    keydown,
  };
}
