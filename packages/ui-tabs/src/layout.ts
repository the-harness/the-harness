import type {
  DockviewApi,
  DockviewWillDropEvent,
  DockviewWillShowOverlayLocationEvent,
} from "dockview-vue";
import { toValue } from "vue";
import {
  PRIMARY_PANEL_ID,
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
        isPrimaryActive: group.activePanel?.id === PRIMARY_PANEL_ID,
      }),
    ),
  );
}

export function resolveTabPosition(
  dock: DockviewApi | undefined,
  descriptor: TabDescriptor,
  rememberedPositions: Readonly<Record<string, TabPosition>>,
  primaryGroupId: string | undefined,
  options?: OpenTabOptions,
): Parameters<DockviewApi["addPanel"]>[0]["position"] {
  if (!dock) return undefined;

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
    const index =
      remembered.index === 0 &&
      remembered.groupId === primaryGroupId &&
      dock.getPanel(PRIMARY_PANEL_ID)
        ? 1
        : remembered.index;
    return {
      referenceGroup: remembered.groupId,
      direction: "within",
      index,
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
): void {
  const transfer = event.getData();
  if (transfer?.panelId === PRIMARY_PANEL_ID) {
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
  if (event.kind !== "tab" || event.panel?.id === PRIMARY_PANEL_ID) {
    event.preventDefault();
  }
}
