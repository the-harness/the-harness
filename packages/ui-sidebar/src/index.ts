import { inject, OrderedList } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type {
  ActivityBarLocation,
  DropPosition,
  ResolvedViewPanel,
  ViewPanel,
  ViewTitleAction,
} from "@harness/ui-components-view";
import {
  TabWithSeedSync,
  UiStorageService,
} from "@harness/ui-storage";
import {
  computed,
  getCurrentScope,
  markRaw,
  onScopeDispose,
  shallowRef,
  toRef,
  toValue,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
  type ShallowRef,
} from "vue";
import { z } from "zod";

export type SidebarSide = "left" | "right";

/** Extensible interface: contribute sidebar panel title bar actions. */
export interface SidebarHooks {
  readonly titleActions: HookSlot<string, readonly ViewTitleAction[]>;
}

interface SidebarBaseState {
  active: readonly (string | null)[];
  viewOrder: readonly string[];
  activityBarLocation: ActivityBarLocation;
  side: SidebarSide;
}

export interface UiSidebar {
  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  readonly views: ComputedRef<readonly string[]>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly side: Ref<SidebarSide>;
  readonly revealed: ShallowRef<object | undefined>;
  usePanel(panel: ViewPanel): void;
  panels(): ResolvedViewPanel[];
  open(id: string): void;
  close(id: string): void;
  show(): void;
  hide(): void;
  move(id: string, targetId: string, position: DropPosition): void;
  reset(): void;
}

export interface SidebarCoreOptions {
  readonly storageKey: string;
  readonly defaultActivityBarLocation: ActivityBarLocation;
  readonly defaultSide: SidebarSide;
}

const activityBarLocationSchema = z.enum(["side", "top", "bottom"]);
const sidebarSideSchema = z.enum(["left", "right"]);

export class SidebarCore implements UiSidebar {
  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  readonly views: ComputedRef<readonly string[]>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly side: Ref<SidebarSide>;
  readonly revealed: ShallowRef<object | undefined>;

  private readonly state: SidebarBaseState;
  private readonly parent?: SidebarCore;
  private readonly registeredPanels = new OrderedList<ViewPanel>();
  private readonly disposed = shallowRef(false);

  constructor(options: SidebarCoreOptions | { readonly parent: SidebarCore }) {
    if ("parent" in options) {
      onScopeDispose(() => { this.disposed.value = true; });
      const parent = options.parent;
      this.parent = parent;
      this.state = parent.state;
      this.hooks = parent.hooks;
      this.revealed = parent.revealed;
      this.activityBarLocation = parent.activityBarLocation;
      this.side = parent.side;
      this.views = parent.views;
    } else {
      this.hooks = {
        titleActions: new HookSlot(),
      };
      this.revealed = shallowRef(undefined);
      const storage = inject(UiStorageService);
      this.state = storage.use(
        options.storageKey,
        {
          active: z.array(z.string().nullable()).readonly().default([]),
          viewOrder: z.array(z.string()).readonly().default([]),
          activityBarLocation: activityBarLocationSchema.default(options.defaultActivityBarLocation),
          side: sidebarSideSchema.default(options.defaultSide),
        },
        new TabWithSeedSync(),
      );
      this.views = computed(() => this.state.active.filter((id): id is string => id !== null));
      this.activityBarLocation = toRef(this.state, "activityBarLocation");
      this.side = toRef(this.state, "side");
    }
    const available = computed(() => new Set(this.panels().map((entry) => entry.id)));
    const current = computed(
      () => this.state.active.find((id) => id === null || available.value.has(id)) ?? null,
    );
    this.visible = computed(() => current.value !== null);
    this.active = computed(() =>
      this.state.active.find((id): id is string => id !== null && available.value.has(id)),
    );
  }

  createChild(): SidebarCore {
    return new SidebarCore({ parent: this });
  }

  private isVisible(explicitWhen?: MaybeRefOrGetter<boolean>): boolean {
    return explicitWhen === undefined ? true : Boolean(toValue(explicitWhen));
  }

  private hasView(id: string): boolean {
    return this.panels().some((panel) => panel.id === id);
  }

  private pushActive(entry: string | null): void {
    if (this.parent) {
      this.parent.pushActive(entry);
      return;
    }
    const history = this.state.active;
    if (history[0] !== entry) {
      this.state.active = [entry, ...history.filter((item) => item !== entry)];
    }
  }

  reset(): void {
    if (this.parent) {
      this.parent.reset();
      return;
    }
    this.state.active = [];
    this.state.viewOrder = [];
  }

  private resolvePanel(panel: ViewPanel): ResolvedViewPanel {
    const baseTitleActions = toValue(panel.titleActions) ?? [];
    const titleActions = this.hooks.titleActions.run(panel.id, () => baseTitleActions);
    return {
      ...panel,
      title: toValue(panel.title),
      icon: toValue(panel.icon),
      titleActions: titleActions.length > 0 ? [...titleActions] : undefined,
    };
  }

  usePanel(panel: ViewPanel): void {
    if (!getCurrentScope()?.active) {
      throw new Error("usePanel() requires an active EffectScope");
    }
    this.registeredPanels.add(markRaw(panel));
  }

  private collectPanels(): ResolvedViewPanel[] {
    // A cached workspace sidebar must stop rendering inherited panels once its scope is gone.
    if (this.disposed.value) return [];
    const byId = new Map<string, ResolvedViewPanel>();
    if (this.parent) {
      for (const panel of this.parent.collectPanels()) {
        byId.set(panel.id, panel);
      }
    }
    for (const panel of this.registeredPanels.values) {
      if (this.isVisible(panel.when)) {
        byId.set(panel.id, this.resolvePanel(panel));
      }
    }
    return [...byId.values()];
  }

  panels(): ResolvedViewPanel[] {
    return sortByOrder(this.collectPanels(), this.state.viewOrder);
  }

  open(id: string): void {
    if (!this.hasView(id)) return;
    this.pushActive(id);
    this.revealed.value = {};
  }

  close(id: string): void {
    if (!this.state.active.includes(id)) return;
    this.state.active = this.state.active.filter((entry) => entry !== id);
  }

  show(): void {
    const target = this.active.value ?? this.panels()[0]?.id;
    if (target) this.pushActive(target);
    this.revealed.value = {};
  }

  hide(): void {
    this.pushActive(null);
  }

  move(id: string, targetId: string, position: DropPosition): void {
    const currentIds = this.panels().map((panel) => panel.id);
    const next = reorderIds(currentIds, this.state.viewOrder, id, targetId, position);
    if (next) this.state.viewOrder = next;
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
  persistedOrder: readonly string[],
  id: string,
  targetId: string,
  position: DropPosition,
): string[] | undefined {
  if (id === targetId) return undefined;
  const order = [...persistedOrder];
  for (const itemId of currentIds) {
    if (!order.includes(itemId)) order.push(itemId);
  }
  const fromIndex = order.indexOf(id);
  if (fromIndex === -1 || !order.includes(targetId)) return undefined;
  order.splice(fromIndex, 1);
  const targetIndex = order.indexOf(targetId);
  if (targetIndex === -1) return undefined;
  order.splice(position === "before" ? targetIndex : targetIndex + 1, 0, id);
  return order;
}

export { default as SidebarPart } from "./SidebarPart.vue";
