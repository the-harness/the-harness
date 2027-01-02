import type {
  DockviewApi,
  DockviewWillDropEvent,
  DockviewWillShowOverlayLocationEvent,
} from "dockview-vue";
import { toValue } from "vue";
import {
  TabDescriptor,
  type OpenTabOptions,
  type TabDirection,
  type TabGroupSnapshot,
  type TabInstance,
  type TabPosition,
} from "./types.ts";

export const TAB_MINIMUM_HEIGHT = 90;

export function toDockDirection(direction: TabDirection): "left" | "right" | "above" | "below" {
  return direction === "up" ? "above" : direction === "down" ? "below" : direction;
}

export function buildGroupSnapshots(
  dock: DockviewApi | undefined,
  tabs: ReadonlyMap<string, TabInstance>,
): readonly TabGroupSnapshot[] {
  return Object.freeze(
    (dock?.groups ?? []).map((group) =>
      Object.freeze({
        id: group.id,
        tabIds: Object.freeze(
          group.panels.filter((panel) => tabs.has(panel.id)).map((panel) => panel.id),
        ),
        pinnedTabIds: Object.freeze(
          group.panels
            .filter((panel) => tabs.has(panel.id) && panel.api.isPinned)
            .map((panel) => panel.id),
        ),
        activeTabId:
          group.activePanel && tabs.has(group.activePanel.id)
            ? group.activePanel.id
            : undefined,
        isActive: dock?.activeGroup === group,
        hasForeignPanels: group.panels.some((panel) => !tabs.has(panel.id)),
      }),
    ),
  );
}

export function countPrimaryPanels(
  group: DockviewApi["groups"][number] | undefined,
  tabs: ReadonlyMap<string, TabInstance>,
): number {
  if (!group) return 0;
  let count = 0;
  for (const panel of group.panels) {
    if (tabs.get(panel.id)?.primary) count++;
  }
  return count;
}

export function resolveTabPosition(
  dock: DockviewApi | undefined,
  descriptor: TabDescriptor,
  rememberedPositions: Readonly<Record<string, TabPosition>>,
  primaryGroupId: string | undefined,
  tabs: ReadonlyMap<string, TabInstance>,
  options?: OpenTabOptions,
  primary = false,
): Parameters<DockviewApi["addPanel"]>[0]["position"] {
  if (!dock) return undefined;

  if (primary) {
    const primaryGroup =
      (primaryGroupId ? dock.getGroup(primaryGroupId) : undefined) ?? dock.groups[0];
    if (primaryGroup) {
      return {
        referenceGroup: primaryGroup.id,
        direction: "within",
        index: countPrimaryPanels(primaryGroup, tabs),
      };
    }
    return undefined;
  }

  const groupId = toValue(options?.groupId);
  if (groupId && dock.getGroup(groupId)) {
    return { referenceGroup: groupId, direction: "within" };
  }
  const split = options?.split;
  if (split) {
    const reference = split.referenceGroupId ? dock.getGroup(split.referenceGroupId) : dock.activeGroup;
    if (reference) {
      const below =
        split.belowWhenNarrowerThan !== undefined &&
        reference.api.width < split.belowWhenNarrowerThan &&
        reference.api.height >= reference.minimumHeight + TAB_MINIMUM_HEIGHT;
      return {
        referenceGroup: reference.id,
        direction: toDockDirection(below ? "down" : split.direction),
      };
    }
  }
  const remembered = rememberedPositions[descriptor.key];
  if (remembered && dock.getGroup(remembered.groupId)) {
    const primaryGroup = primaryGroupId ? dock.getGroup(primaryGroupId) : undefined;
    const minIndex =
      remembered.groupId === primaryGroupId ? countPrimaryPanels(primaryGroup, tabs) : 0;
    return {
      referenceGroup: remembered.groupId,
      direction: "within",
      index: Math.max(remembered.index, minIndex),
    };
  }
  if (dock.activeGroup) {
    return { referenceGroup: dock.activeGroup.id, direction: "within" };
  }
  return undefined;
}

export function preventPrimaryDrop(
  event: DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent,
  primaryGroupId: string | undefined,
  isPrimary: (panelId: string) => boolean,
): void {
  const transfer = event.getData();
  if (transfer?.panelId && isPrimary(transfer.panelId)) {
    event.preventDefault();
    return;
  }
  if (event.position !== "left") return;
  // Root drop target (group is undefined) on the left edge would place a new group before the primary group.
  if (!event.group) {
    event.preventDefault();
    return;
  }
  if (!primaryGroupId || event.group.id !== primaryGroupId) {
    return;
  }
  if (event.kind !== "tab" || (event.panel && isPrimary(event.panel.id))) {
    event.preventDefault();
  }
}
