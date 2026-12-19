import { ExtensibleVariants, type SerializedVariant } from "@harness/variants";
import type {
  DockviewApi,
  DockviewWillDropEvent,
  DockviewWillShowOverlayLocationEvent,
  SerializedDockview,
} from "dockview-vue";
import {
  DegradedTabDescriptor,
  PRIMARY_PANEL_ID,
  TabDescriptor,
  type OpenTabOptions,
  type TabDirection,
  type TabGroupSnapshot,
  type TabInstance,
  type TabPosition,
} from "./types.ts";

export const TAB_MINIMUM_HEIGHT = 90;

export interface PendingRestoredTab {
  readonly tabId: string;
  readonly descriptor: TabDescriptor;
  readonly title: string;
}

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

export function parseRestorablePanels(
  layout: SerializedDockview,
  knownPanelIds: ReadonlySet<string>,
  hasRenderer: (descriptor: TabDescriptor) => boolean,
): PendingRestoredTab[] | undefined {
  if (!layout?.panels || typeof layout.panels !== "object") {
    return undefined;
  }

  const pending: PendingRestoredTab[] = [];
  const degradePanel = (panel: { readonly id: string; readonly title?: unknown }, reason: string) => {
    const originalTitle = typeof panel.title === "string" && panel.title ? panel.title : undefined;
    const descriptor = DegradedTabDescriptor.create({
      degradedTabId: panel.id,
      reason,
      originalTitle,
    });
    pending.push({
      tabId: panel.id,
      descriptor,
      title: originalTitle ?? descriptor.defaultTitle,
    });
  };

  for (const panel of Object.values(layout.panels)) {
    if (!panel || typeof panel !== "object" || typeof panel.id !== "string") {
      return undefined;
    }
    if (knownPanelIds.has(panel.id)) continue;
    const params = panel.params as { readonly tabId?: unknown; readonly input?: unknown } | undefined;
    if (params?.tabId !== panel.id || !params.input || typeof params.input !== "object") {
      degradePanel(panel, "Missing or invalid tab parameters");
      continue;
    }
    let descriptor: unknown;
    try {
      descriptor = ExtensibleVariants.deserialize(params.input as SerializedVariant);
    } catch (error) {
      degradePanel(panel, error instanceof Error ? error.message : String(error));
      continue;
    }
    if (!(descriptor instanceof TabDescriptor)) {
      degradePanel(panel, "Deserialized value is not a tab descriptor");
      continue;
    }
    if (descriptor instanceof DegradedTabDescriptor) {
      pending.push({
        tabId: panel.id,
        descriptor,
        title: typeof panel.title === "string" && panel.title ? panel.title : descriptor.defaultTitle,
      });
      continue;
    }
    if (!hasRenderer(descriptor)) {
      degradePanel(panel, "No renderer registered for tab");
      continue;
    }
    let defaultTitle: string;
    try {
      descriptor.validate?.();
      const key = descriptor.key;
      defaultTitle = descriptor.defaultTitle;
      if (typeof key !== "string" || !key || typeof defaultTitle !== "string") {
        throw new Error("Tab descriptor returned an invalid key or title");
      }
    } catch (error) {
      degradePanel(panel, error instanceof Error ? error.message : String(error));
      continue;
    }
    pending.push({
      tabId: panel.id,
      descriptor,
      title: typeof panel.title === "string" && panel.title ? panel.title : defaultTitle,
    });
  }
  return pending;
}

export function resolveTabPosition(
  dock: DockviewApi | undefined,
  descriptor: TabDescriptor,
  rememberedPositions: Readonly<Record<string, TabPosition>>,
  primaryGroupId: string | undefined,
  options?: OpenTabOptions,
): Parameters<DockviewApi["addPanel"]>[0]["position"] {
  if (!dock) return undefined;

  if (options?.groupId && dock.getGroup(options.groupId)) {
    return { referenceGroup: options.groupId, direction: "within" };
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
