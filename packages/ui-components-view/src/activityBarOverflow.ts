/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: CompositeBar
 * Adaptation: Fits activity bar view contributions into available space, keeping active views visible and spilling remaining items into an overflow menu.
 * Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License.
 */

export interface ActivityBarOverflowResult<T extends { readonly id: string }> {
  readonly shown: readonly T[];
  readonly overflow: readonly T[];
}

export function fitActivityBarViews<T extends { readonly id: string }>(
  views: readonly T[],
  visible: ReadonlySet<string>,
  availableSize: number,
  itemSize: number,
  overflowSize: number,
  gap = 0,
): ActivityBarOverflowResult<T> {
  if (views.length === 0 || itemSize <= 0 || !Number.isFinite(availableSize)) {
    return { shown: views, overflow: [] };
  }

  const totalSize = (count: number, hasOverflow: boolean): number => {
    if (count <= 0) return hasOverflow ? overflowSize : 0;
    const itemsSize = count * itemSize + (count - 1) * gap;
    return hasOverflow ? itemsSize + gap + overflowSize : itemsSize;
  };

  if (totalSize(views.length, false) <= availableSize) {
    return { shown: views, overflow: [] };
  }

  let maxShown = 0;
  while (maxShown < views.length && totalSize(maxShown + 1, true) <= availableSize) {
    maxShown++;
  }

  let shown = views.slice(0, maxShown);
  if (maxShown > 0) {
    const active = views.find((view) => visible.has(view.id));
    if (active && !shown.some((view) => view.id === active.id)) {
      shown = [...views.slice(0, maxShown - 1), active];
    }
  }

  const shownIds = new Set(shown.map((view) => view.id));
  return {
    shown,
    overflow: views.filter((view) => !shownIds.has(view.id)),
  };
}
