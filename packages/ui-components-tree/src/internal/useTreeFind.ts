/// <reference path="./monaco-filters.d.ts" />
/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView, HighlightedLabel
 * Adaptation: Search loaded paths without writing temporary expansion to the provider.
 * Find behavior follows VS Code b0cde0ca5a61c7980ff9045ddd201ce968410e85, abstractTree.ts.
 */
import { matchesContiguousSubString, matchesFuzzy2 } from "monaco-editor/esm/vs/base/common/filters.js";
import { computed, reactive, watch, type Ref } from "vue";
import type { TreeMatch, TreeNode } from "../types.ts";
import { rowLabel } from "./row.ts";
import { visibleRows } from "./rows.ts";

export function useTreeFind(
  props: { nodes: readonly TreeNode[]; compactFolders?: boolean },
  expanded: Ref<string[]>,
) {
  const find = reactive({ open: false, pattern: "", filter: false, fuzzy: true });
  const collapsed = reactive(new Set<string>());
  const loaded = computed(() => visibleRows(props.nodes, undefined, props.compactFolders));
  const result = computed(() => {
    if (!find.pattern) return;
    const match = find.fuzzy ? matchesFuzzy2 : matchesContiguousSubString;
    const matches = new Map<string, readonly TreeMatch[]>();
    const parents = new Set<string>();
    for (const row of loaded.value.rows) {
      const ranges = match(find.pattern, rowLabel(row));
      if (!ranges) continue;
      matches.set(row.node.id, ranges);
      for (const parent of row.ancestors) parents.add(parent);
    }
    return { matches, parents };
  });
  const included = computed(() => {
    if (!find.filter || !result.value) return;
    const ids = new Set([...result.value.parents, ...result.value.matches.keys()]);
    if (props.compactFolders) {
      for (const row of loaded.value.rows) {
        if (!ids.has(row.node.id)) continue;
        for (const part of row.compressedNodes ?? []) ids.add(part.id);
      }
    }
    return ids;
  });
  const expandedSet = computed(() => {
    const next = new Set(expanded.value);
    if (result.value) {
      for (const id of result.value.parents) {
        if (collapsed.has(id)) next.delete(id);
        else next.add(id);
      }
    }
    return next;
  });
  watch(() => [find.pattern, find.filter, find.fuzzy], () => collapsed.clear(), { flush: "sync" });

  function setTemporaryExpansion(id: string, value: boolean) {
    if (!result.value?.parents.has(id)) return false;
    if (value) collapsed.delete(id);
    else collapsed.add(id);
    return true;
  }

  return { find, result, included, expandedSet, setTemporaryExpansion };
}
