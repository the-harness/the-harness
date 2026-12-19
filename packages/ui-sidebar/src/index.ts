import { OrderedMap } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type {
  ActivityBarContribution,
  ActivityBarLocation,
  DropPosition,
  ViewPanel,
  ViewSection,
  ViewTitleAction,
} from "@harness/ui-components-view";
import {
  CrossTabSync,
  type StorageFields,
  type StorageState,
  type UiStorageService,
} from "@harness/ui-storage";
import {
  computed,
  getCurrentScope,
  markRaw,
  onScopeDispose,
  shallowRef,
  toRef,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from "vue";
import { z } from "zod";

export type SidebarSide = "left" | "right";

/** Extensible interface: contribute sidebar panel or section title bar actions. */
export interface SidebarHooks {
  readonly titleActions: HookSlot<string, readonly ViewTitleAction[]>;
}

export interface SidebarBaseState {
  visible: boolean;
  viewOrder: readonly string[];
  activityBarLocation: ActivityBarLocation;
  side: SidebarSide;
}

export interface UiSidebar {
  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly side: Ref<SidebarSide>;
  readonly revealed: ShallowRef<object | undefined>;
  usePanel(panel: ViewPanel): void;
  useActivity(activity: ActivityBarContribution): void;
  useSection(section: ViewSection): void;
  panels(): ViewPanel[];
  activities(): ActivityBarContribution[];
  sections(panelId: string): ViewSection[];
  open(id: string): void;
  close(id: string): void;
  show(): void;
  hide(): void;
  move(id: string, targetId: string, position: DropPosition): void;
  reset(): void;
}

export interface SidebarCoreOptions<TExtraFields extends StorageFields = Record<string, never>> {
  readonly storage: UiStorageService;
  readonly storageKey: string;
  readonly defaultActivityBarLocation: ActivityBarLocation;
  readonly defaultSide: SidebarSide;
  readonly extraFields: TExtraFields;
  readonly onClose: (id: string) => void;
  readonly onPanelDispose?: (id: string) => void;
}

const activityBarLocationSchema = z.enum(["side", "top", "bottom"]);
const sidebarSideSchema = z.enum(["left", "right"]);

function isActionActivity(activity: ActivityBarContribution): boolean {
  return "run" in activity || "menu" in activity;
}

export class SidebarCore<TExtraFields extends StorageFields = Record<string, never>> {
  readonly hooks: SidebarHooks = {
    titleActions: new HookSlot(),
  };

  readonly visible: ComputedRef<boolean>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly side: Ref<SidebarSide>;
  readonly revealed: ShallowRef<object | undefined> = shallowRef(undefined);

  private readonly baseState: SidebarBaseState;
  readonly state: SidebarBaseState & StorageState<TExtraFields>;
  readonly registeredPanels = new OrderedMap<string, ViewPanel>();
  readonly registeredActivities = new OrderedMap<string, ActivityBarContribution>();
  readonly registeredSections = new OrderedMap<string, ViewSection>();

  private readonly onClose: (id: string) => void;
  private readonly onPanelDispose?: (id: string) => void;
  private readonly panelOwners = new Map<string, object>();
  private readonly activityOwners = new Map<string, object>();
  private readonly sectionOwners = new Map<string, object>();

  constructor(options: SidebarCoreOptions<TExtraFields>) {
    this.onClose = options.onClose;
    this.onPanelDispose = options.onPanelDispose;
    const state = options.storage.use(
      options.storageKey,
      {
        ...options.extraFields,
        visible: z.boolean().default(false),
        viewOrder: z.array(z.string()).readonly().default([]),
        activityBarLocation: activityBarLocationSchema.default(options.defaultActivityBarLocation),
        side: sidebarSideSchema.default(options.defaultSide),
      },
      new CrossTabSync(),
    );
    this.baseState = state as unknown as SidebarBaseState;
    this.state = state as unknown as SidebarBaseState & StorageState<TExtraFields>;
    this.visible = computed(() => this.baseState.visible);
    this.activityBarLocation = toRef(this.baseState, "activityBarLocation");
    this.side = toRef(this.baseState, "side");
  }

  private hasViewActivity(id: string): boolean {
    const activity = this.registeredActivities.get(id);
    return activity !== undefined && !isActionActivity(activity);
  }

  hasView(id: string): boolean {
    return this.registeredPanels.has(id) || this.hasViewActivity(id);
  }

  resetBase(): void {
    this.baseState.visible = false;
    this.baseState.viewOrder = [];
  }

  private applyTitleActions<
    T extends { readonly id: string; readonly titleActions?: readonly ViewTitleAction[] },
  >(item: T): T {
    const titleActions = this.hooks.titleActions.run(item.id, () => item.titleActions ?? []);
    if (titleActions.length > 0) {
      return { ...item, titleActions: [...titleActions] };
    }
    return item.titleActions ? { ...item, titleActions: undefined } : item;
  }

  usePanel(panel: ViewPanel): void {
    if (!getCurrentScope()?.active) {
      throw new Error("usePanel() requires an active EffectScope");
    }
    const id = panel.id;
    const owner = {};
    this.panelOwners.set(id, owner);
    onScopeDispose(() => {
      if (this.panelOwners.get(id) !== owner) return;
      this.panelOwners.delete(id);
      this.registeredPanels.delete(id);
      this.onPanelDispose?.(id);
    });
    this.registeredPanels.set(id, markRaw(panel));
  }

  useActivity(activity: ActivityBarContribution): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useActivity() requires an active EffectScope");
    }
    const id = activity.id;
    const owner = {};
    const previous = this.registeredActivities.get(id);
    this.activityOwners.set(id, owner);
    onScopeDispose(() => {
      if (this.activityOwners.get(id) !== owner) return;
      this.activityOwners.delete(id);
      this.registeredActivities.delete(id);
      if (!isActionActivity(activity) && !this.hasView(id)) {
        this.onClose(id);
      }
    });
    this.registeredActivities.set(id, markRaw(activity));
    if (
      previous &&
      !isActionActivity(previous) &&
      isActionActivity(activity) &&
      !this.hasView(id)
    ) {
      this.onClose(id);
    }
  }

  useSection(section: ViewSection): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useSection() requires an active EffectScope");
    }
    const id = section.id;
    const owner = {};
    this.sectionOwners.set(id, owner);
    onScopeDispose(() => {
      if (this.sectionOwners.get(id) !== owner) return;
      this.sectionOwners.delete(id);
      this.registeredSections.delete(id);
    });
    this.registeredSections.set(id, markRaw(section));
  }

  panels(): ViewPanel[] {
    const items = [...this.registeredPanels.values()].map((panel) => this.applyTitleActions(panel));
    return sortByOrder(items, this.baseState.viewOrder);
  }

  activities(): ActivityBarContribution[] {
    const items: ActivityBarContribution[] = [
      ...this.panels(),
      ...this.registeredActivities.values(),
    ];
    return sortByOrder(items, this.baseState.viewOrder);
  }

  sections(panelId: string): ViewSection[] {
    return [...this.registeredSections.values()]
      .filter((section) => section.panelId === panelId)
      .map((section) => this.applyTitleActions(section));
  }

  show(): void {
    this.baseState.visible = true;
    this.revealed.value = {};
  }

  hide(): void {
    this.baseState.visible = false;
  }

  move(id: string, targetId: string, position: DropPosition): void {
    const currentIds = this.activities().map((activity) => activity.id);
    const next = reorderIds(currentIds, this.baseState.viewOrder, id, targetId, position);
    if (next) this.baseState.viewOrder = next;
  }
}

export function sortByOrder<T extends { readonly id: string }>(
  items: readonly T[],
  order: readonly string[],
): T[] {
  if (order.length === 0 || items.length <= 1) return [...items];
  const rank = new Map<string, number>();
  for (const id of order) {
    if (!rank.has(id)) rank.set(id, rank.size);
  }
  const ordered: T[] = [];
  const unordered: T[] = [];
  for (const item of items) {
    if (rank.has(item.id)) ordered.push(item);
    else unordered.push(item);
  }
  ordered.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  return [...ordered, ...unordered];
}

export function reorderIds(
  currentIds: readonly string[],
  persisted: readonly string[],
  id: string,
  targetId: string,
  position: DropPosition,
): string[] | undefined {
  if (id === targetId) return undefined;
  const fromIdx = currentIds.indexOf(id);
  const targetIdx = currentIds.indexOf(targetId);
  if (fromIdx === -1 || targetIdx === -1) return undefined;
  if (
    (position === "before" && fromIdx === targetIdx - 1) ||
    (position === "after" && fromIdx === targetIdx + 1)
  ) {
    return undefined;
  }
  // Merge persisted IDs first so temporarily unmounted views keep their relative slot.
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const entryId of [...persisted, ...currentIds]) {
    if (seen.has(entryId)) continue;
    seen.add(entryId);
    merged.push(entryId);
  }
  const next = merged.filter((entryId) => entryId !== id);
  const targetIndex = next.indexOf(targetId);
  if (targetIndex === -1) return undefined;
  next.splice(position === "before" ? targetIndex : targetIndex + 1, 0, id);
  return next;
}

export { default as SidebarPart } from "./SidebarPart.vue";
