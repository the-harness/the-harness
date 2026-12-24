/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: ActivityBar, CompositeBar
 * Adaptation: Activity bar drag-and-drop targeting and 40%/60% hysteresis following VS Code b0cde0ca5a61c7980ff9045ddd201ce968410e85 compositeBar.ts, compositeBarActions.ts, and dnd.ts.
 * Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License.
 */

export const ACTIVITY_BAR_DRAG_MIME = "application/x-harness-activity-bar";

export type ActivityBarOrientation = "vertical" | "horizontal";
export type DropPosition = "before" | "after";

export interface ActivityBarDropTarget {
  readonly targetId: string;
  readonly position: DropPosition;
}

export interface ActivityBarItemBox {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

interface ActiveDrag {
  readonly barId: symbol;
  readonly viewId: string;
}

// Mirrors VS Code's LocalSelectionTransfer since browsers hide dataTransfer payloads during dragover.
let activeDrag: ActiveDrag | null = null;

export function startActivityBarDrag(barId: symbol, viewId: string): void {
  activeDrag = { barId, viewId };
}

export function getActivityBarDrag(barId: symbol): string | null {
  return activeDrag?.barId === barId ? activeDrag.viewId : null;
}

export function clearActivityBarDrag(barId: symbol): void {
  if (activeDrag?.barId === barId) activeDrag = null;
}

export function measureActivityBarItems(
  container: HTMLElement,
  orientation: ActivityBarOrientation,
): ActivityBarItemBox[] {
  const vertical = orientation === "vertical";
  const items: ActivityBarItemBox[] = [];
  for (const element of container.querySelectorAll<HTMLElement>(":scope > [data-view-id]")) {
    const id = element.dataset.viewId;
    if (!id) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    items.push({
      id,
      start: vertical ? rect.top : rect.left,
      end: vertical ? rect.bottom : rect.right,
    });
  }
  return items;
}

export function resolveActivityBarDropTarget(
  items: readonly ActivityBarItemBox[],
  pointer: number,
  draggedId: string,
  previous: ActivityBarDropTarget | null,
): ActivityBarDropTarget | null {
  if (items.length <= 1) return null;
  const fromIndex = items.findIndex((item) => item.id === draggedId);
  if (fromIndex === -1) return null;

  let candidate: ActivityBarDropTarget | null = null;
  const first = items[0]!;
  const last = items[items.length - 1]!;

  if (pointer < first.start) {
    candidate = { targetId: first.id, position: "before" };
  } else if (pointer > last.end) {
    candidate = { targetId: last.id, position: "after" };
  } else {
    for (let index = 0; index < items.length; index++) {
      const item = items[index]!;
      if (pointer >= item.start && pointer <= item.end) {
        const size = item.end - item.start;
        // 40%/60% hysteresis band prevents midpoint flicker (VS Code CompositeActionViewItem.updateFromDragging).
        const forceBefore = pointer <= item.start + size * 0.4;
        const forceAfter = pointer > item.end - size * 0.4;
        const preferBefore = pointer <= item.start + size * 0.5;
        const lastPosition = previous?.targetId === item.id ? previous.position : undefined;
        const before =
          forceBefore ||
          (preferBefore && !lastPosition) ||
          (!forceAfter && lastPosition === "before");
        candidate = { targetId: item.id, position: before ? "before" : "after" };
        break;
      }
      const next = items[index + 1];
      if (next && pointer > item.end && pointer < next.start) {
        const midpoint = (item.end + next.start) / 2;
        candidate =
          pointer <= midpoint
            ? { targetId: item.id, position: "after" }
            : { targetId: next.id, position: "before" };
        break;
      }
    }
  }

  if (!candidate) return null;
  const targetIndex = items.findIndex((item) => item.id === candidate.targetId);
  if (
    targetIndex === -1 ||
    targetIndex === fromIndex ||
    (candidate.position === "before" && targetIndex === fromIndex + 1) ||
    (candidate.position === "after" && targetIndex === fromIndex - 1)
  ) {
    return null;
  }
  return candidate;
}
