/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView, List
 * Adaptation: Fixed-height rows, embedded scroll parents and Classic sticky ancestors.
 * Sticky scroll follows VS Code b0cde0ca5a61c7980ff9045ddd201ce968410e85, abstractTree.ts.
 */
import { computed, ref, watch, type Ref } from "vue";
import type { TreeRow } from "../types.ts";
import { rowHeight } from "./row.ts";

function scrollParent(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
}

export function useTreeViewport(
  props: { height?: number | "auto"; stickyScroll?: boolean; stickyScrollMaxItemCount?: number },
  viewport: Ref<HTMLElement | undefined>,
  rows: Readonly<Ref<readonly TreeRow[]>>,
  indexOf: (id?: string) => number,
  focused: Ref<string | undefined>,
  findHeight: Readonly<Ref<number>>,
) {
  const isAutoHeight = computed(() => props.height === "auto");
  const totalHeight = computed(() => rows.value.length * rowHeight);
  const measuredHeight = ref(0);
  const viewHeight = computed(() => {
    if (typeof props.height === "number") return Math.max(0, props.height - findHeight.value);
    return Math.max(0, measuredHeight.value - (parent ? findHeight.value : 0));
  });
  const scrollTop = ref(0);
  let parent: HTMLElement | undefined;

  // A preceding section can move an auto-height tree without resizing it or its scroll parent.
  function viewportTop() {
    if (!parent || !viewport.value) return scrollTop.value;
    return parent.getBoundingClientRect().top + parent.clientTop + findHeight.value -
      viewport.value.getBoundingClientRect().top;
  }

  watch([viewport, isAutoHeight, findHeight], ([el, auto], _, onCleanup) => {
    if (!el) return;
    parent = auto ? scrollParent(el) : undefined;
    const measure = () => {
      measuredHeight.value = (parent ?? el).clientHeight;
      if (parent) scrollTop.value = Math.max(0, viewportTop());
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (parent) {
      observer.observe(parent);
      parent.addEventListener("scroll", measure, { passive: true });
    }
    onCleanup(() => {
      observer.disconnect();
      parent?.removeEventListener("scroll", measure);
    });
  }, { flush: "post" });

  const stickyLimit = computed(() => props.stickyScroll === false ? 0 : Math.min(
    Math.max(1, Math.floor(props.stickyScrollMaxItemCount ?? 7)),
    Math.floor(viewHeight.value * 0.4 / rowHeight),
  ));
  const sticky = computed(() => {
    const positions = new Map<string, number>();
    const top = scrollTop.value;
    if (top <= 0) return positions;
    // Inspect the row under each sticky slot. The last descendant pushes its parent out.
    const first = Math.floor(top / rowHeight);
    for (let level = 0; level < stickyLimit.value; level++) {
      const index = first + level;
      const row = rows.value[index];
      if (!row) break;
      const next = rows.value[index + 1];
      const id = row.ancestors[level] ?? row.node.id;
      const end = next?.ancestors[level] !== id;
      if (id === row.node.id && (end || top === first * rowHeight)) break;
      positions.set(id, end ? index * rowHeight : top + level * rowHeight);
      if (end) break;
    }
    return positions;
  });
  const stickyHeight = computed(() => sticky.value.size * rowHeight);

  function setScroll(top: number, start = viewportTop()) {
    if (isAutoHeight.value) {
      if (parent) parent.scrollTop += top - start;
      return;
    }
    scrollTop.value = Math.max(0, Math.min(totalHeight.value - viewHeight.value, top));
    if (viewport.value) viewport.value.scrollTop = scrollTop.value;
  }

  function reveal(index: number) {
    const row = rows.value[index];
    if (!row || viewHeight.value <= 0) return;
    const top = index * rowHeight;
    const start = viewportTop();
    const inset = Math.min(row.ancestors.length, stickyLimit.value) * rowHeight;
    if (top < start + inset) setScroll(top - inset, start);
    else if (top + rowHeight > start + viewHeight.value) setScroll(top + rowHeight - viewHeight.value, start);
  }

  watch([totalHeight, viewHeight], ([, height], [, previousHeight]) => {
    if (!isAutoHeight.value) setScroll(scrollTop.value);
    if (height !== previousHeight && viewport.value?.parentElement?.matches(":focus-within")) {
      reveal(indexOf(focused.value));
    }
  });
  // A resize can increase the scroll range beyond what the old DOM allowed.
  watch([totalHeight, viewHeight], () => {
    if (!isAutoHeight.value && viewport.value) viewport.value.scrollTop = scrollTop.value;
  }, { flush: "post" });

  const renderedRows = computed(() => {
    if (isAutoHeight.value) return rows.value;
    const first = Math.max(0, Math.floor(scrollTop.value / rowHeight) - 1);
    const last = Math.ceil((scrollTop.value + viewHeight.value) / rowHeight) + 1;
    const result = rows.value.slice(first, last);
    if (sticky.value.size) {
      const pinned: TreeRow[] = [];
      for (const id of sticky.value.keys()) {
        const index = indexOf(id);
        if (index < first) pinned.push(rows.value[index]);
      }
      return pinned.concat(result);
    }
    return result;
  });
  return { isAutoHeight, totalHeight, viewHeight, scrollTop, sticky, stickyHeight, setScroll, reveal, renderedRows };
}
