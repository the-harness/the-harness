import { createDescriptor, CurrentScope, inject, type Scope } from "@harness/di";
import { UiStorageService } from "@harness/ui-storage";
import { ExtensibleVariants, type VariantConstructor } from "@harness/variants";
import type {
  DockviewApi,
  DockviewWillDropEvent,
  DockviewWillShowOverlayLocationEvent,
  IDockviewPanel,
} from "dockview-vue";
import {
  computed,
  effectScope,
  markRaw,
  nextTick,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  watch,
  watchSyncEffect,
  type Component,
  type ComputedRef,
  type Ref,
} from "vue";
import { z } from "zod";
export interface WorkbenchActionShortcut {
  readonly formatted: { readonly value: string };
}

export interface WorkbenchAction {
  id: string;
  title: string;
  icon: string;
  shortcut?: WorkbenchActionShortcut;
  isActive?: () => boolean;
  run: () => void;
}
import { createTabMenu, createTabMoveMenu } from "./menus.ts";

export type { TabMenuContext } from "./menus.ts";

export type TabDirection = "left" | "right" | "up" | "down";

export abstract class TabDescriptor extends ExtensibleVariants<{
  pinned?: boolean;
  // Derived by subclasses, so create() must not receive them.
  key?: never;
  defaultTitle?: never;
}> {
  abstract get key(): string;
  abstract get defaultTitle(): string;

  pinned = false;
}

export interface TabRenderer<T extends TabDescriptor = TabDescriptor> {
  descriptor: VariantConstructor<T>;
  component: Component;
  icon?: string | ((descriptor: T) => string);
  titleActions?: WorkbenchAction[];
  location?: "left" | "right" | "below" | "within";
}

export interface TabInstance<T extends TabDescriptor = TabDescriptor> {
  readonly tabId: string;
  readonly descriptor: T;
  readonly scope: Scope;
  title: string;
  dirty: boolean;
  pinned: boolean;
}

export interface TabGroupSnapshot {
  readonly id: string;
  readonly tabIds: readonly string[];
  readonly pinnedTabIds: readonly string[];
  readonly activeTabId: string | undefined;
  readonly isActive: boolean;
  readonly hasForeignPanels: boolean;
}

export interface OpenTabOptions {
  groupId?: string;
  split?: {
    direction: TabDirection;
    referenceGroupId?: string;
    belowWhenNarrowerThan?: number;
  };
  preserveFocus?: boolean;
  pinned?: boolean;
  reuseExisting?: boolean;
  keepMounted?: boolean;
}

const tabMinimumHeight = 90;

export interface TabPosition {
  groupId: string;
  index: number;
}

export class TabContext<T extends TabDescriptor = TabDescriptor> {
  readonly tab: TabInstance<T>;

  constructor(tab: TabInstance<T>) {
    this.tab = tab;
  }

  get descriptor(): T {
    return this.tab.descriptor;
  }
}

export class UiTabsService {
  readonly moveMenu = createTabMoveMenu(this, (id) => this.dock?.getPanel(id));
  readonly menu = createTabMenu(this, (id) => this.dock?.getPanel(id), this.moveMenu);

  readonly tabs = shallowReactive(new Map<string, TabInstance>());
  private readonly groupSnapshots = shallowRef<readonly TabGroupSnapshot[]>([]);
  readonly groups = computed(() => this.groupSnapshots.value);
  readonly revealed = shallowRef<{ readonly panelId: string }>();

  private readonly parentScope = inject(CurrentScope);
  private readonly storage = inject(UiStorageService);
  private readonly tabMemory = this.storage.use("core:ui-workbench:tab-positions", {
    positions: z
      .record(z.string(), z.object({ groupId: z.string(), index: z.number() }))
      .default({}),
  });
  private readonly renderers = shallowReactive(
    new Map<VariantConstructor<any>, { readonly renderer: TabRenderer<any> }>(),
  );
  private dock: DockviewApi | undefined;
  private dockDisposables: Array<{ dispose(): void }> = [];
  private readonly panelFocusMemory = new Map<string, WeakRef<HTMLElement>>();
  private readonly panelFocusListeners = new Map<string, () => void>();
  readonly primaryPanelId: Ref<string | undefined> = shallowRef<string | undefined>(undefined);
  readonly primaryGroupId: ComputedRef<string | undefined> = computed(() => {
    void this.groupSnapshots.value;
    const primaryId = this.primaryPanelId.value;
    return (primaryId && this.dock?.getPanel(primaryId)?.group.id) || this.dock?.groups[0]?.id;
  });
  private enforcingPrimary = false;
  private tabCounter = 0;
  private groupSyncQueued = false;

  constructor() {
    watch(this.primaryPanelId, () => this.enforcePrimaryPosition());
    onScopeDispose(() => {
      this.clearDock();
      this.groupSnapshots.value = [];
    });
  }

  private clearDock(): void {
    this.dockDisposables.forEach((disposable) => disposable.dispose());
    this.dockDisposables = [];
    this.panelFocusListeners.forEach((dispose) => dispose());
    this.panelFocusListeners.clear();
    this.panelFocusMemory.clear();
    this.dock = undefined;
  }

  private syncGroups(): void {
    for (const group of this.dock?.groups ?? []) {
      for (const panel of group.panels) this.recordPanelPosition(panel);
    }
    this.groupSnapshots.value = Object.freeze(
      (this.dock?.groups ?? []).map((group) =>
        Object.freeze({
          id: group.id,
          tabIds: Object.freeze(
            group.panels.filter((panel) => this.tabs.has(panel.id)).map((panel) => panel.id),
          ),
          pinnedTabIds: Object.freeze(
            group.panels
              .filter((panel) => this.tabs.has(panel.id) && panel.api.isPinned)
              .map((panel) => panel.id),
          ),
          activeTabId:
            group.activePanel && this.tabs.has(group.activePanel.id)
              ? group.activePanel.id
              : undefined,
          isActive: this.dock?.activeGroup === group,
          hasForeignPanels: group.panels.some((panel) => !this.tabs.has(panel.id)),
        }),
      ),
    );
  }

  private scheduleGroupSync = (): void => {
    if (this.groupSyncQueued) return;
    this.groupSyncQueued = true;
    queueMicrotask(() => {
      this.groupSyncQueued = false;
      this.syncGroups();
    });
  };

  useRenderer<T extends TabDescriptor>(renderer: TabRenderer<T>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useRenderer() requires an active EffectScope");
    }
    const { descriptor } = renderer;
    const registration = { renderer: markRaw(renderer) };
    onScopeDispose(() => {
      if (this.renderers.get(descriptor) === registration) {
        this.renderers.delete(descriptor);
      }
    });
    this.renderers.set(descriptor, registration);
  }

  readonly #initialized = new WeakMap<TabInstance, Set<string>>();

  runOnce(tab: TabInstance<any>, key: string, fn: () => void): void {
    let keys = this.#initialized.get(tab);
    if (keys === undefined) {
      keys = new Set();
      this.#initialized.set(tab, keys);
    }
    if (keys.has(key)) return;
    keys.add(key);
    tab.scope.run(() => {
      const scope = effectScope();
      try {
        scope.run(fn);
      } catch (error) {
        scope.stop();
        keys.delete(key);
        throw error;
      }
    });
  }

  get(tabId: string): TabInstance | undefined {
    return this.tabs.get(tabId);
  }

  groupForPanel(panelId: string): string | undefined {
    return this.dock?.getPanel(panelId)?.group.id;
  }

  getRenderer(descriptor: TabDescriptor): TabRenderer | undefined {
    let proto: unknown = descriptor.constructor;
    while (proto && proto !== ExtensibleVariants) {
      const found = this.renderers.get(proto as VariantConstructor<any>);
      if (found) return found.renderer;
      proto = Object.getPrototypeOf(proto);
    }
    return undefined;
  }

  open<T extends TabDescriptor>(descriptor: T, options?: OpenTabOptions): TabInstance<T> {
    if (options?.reuseExisting !== false) {
      for (const existing of this.tabs.values()) {
        if (existing.descriptor.key === descriptor.key) {
          if (!options?.preserveFocus) this.reveal(existing.tabId);
          return existing as TabInstance<T>;
        }
      }
    }

    const tabId = `tab-${++this.tabCounter}`;
    const scope = this.parentScope.createChild({ id: `tab:${tabId}` });
    const tab: TabInstance<T> = shallowReactive({
      tabId,
      descriptor,
      scope,
      title: descriptor.defaultTitle,
      dirty: false,
      pinned: options?.pinned ?? descriptor.pinned,
    });
    scope.provide(TabContext, createDescriptor(TabContext, tab));
    this.tabs.set(tabId, tab);

    const dock = this.dock;
    if (dock) {
      const position = this.resolveTabPosition(descriptor, options);
      dock.addPanel({
        id: tabId,
        title: tab.title,
        component: "extension",
        params: {
          tabId,
          input: ExtensibleVariants.serialize(descriptor),
        },
        position,
        inactive: options?.preserveFocus,
        renderer: options?.keepMounted ? "always" : undefined,
        minimumWidth: 200,
        minimumHeight: tabMinimumHeight,
      });
      if (!options?.preserveFocus) this.reveal(tabId);
    }

    scope.run(() => {
      watchSyncEffect(() => {
        const title = tab.title;
        this.dock?.getPanel(tabId)?.api.setTitle(title);
      });
    });

    return tab;
  }

  splitGroup(
    groupId: string,
    direction: TabDirection,
    options?: { copyActiveTab?: boolean },
  ): string | undefined {
    const dock = this.dock;
    if (!dock) return undefined;
    if (direction === "left" && groupId === this.primaryGroupId.value) return undefined;
    const sourceGroup = dock.getGroup(groupId);
    if (!sourceGroup) return undefined;

    const newGroup = dock.addGroup({
      referenceGroup: groupId,
      direction: this.toDockDirection(direction),
    });

    if (options?.copyActiveTab && sourceGroup.activePanel) {
      const activeTab = this.tabs.get(sourceGroup.activePanel.id);
      if (activeTab) {
        const cloned = ExtensibleVariants.deserialize(
          ExtensibleVariants.serialize(activeTab.descriptor),
        ) as TabDescriptor;
        this.open(cloned, {
          groupId: newGroup.id,
          reuseExisting: false,
          keepMounted: sourceGroup.activePanel.api.renderer === "always",
        });
      }
    }

    return newGroup.id;
  }

  move(tabId: string, targetGroupId: string, index?: number): void {
    if (this.primaryPanelId.value === tabId) return;
    const dock = this.dock;
    if (!dock) return;
    const panel = dock.getPanel(tabId);
    const targetGroup = dock.groups.find((group) => group.id === targetGroupId);
    if (!panel || !targetGroup) return;
    const targetIndex =
      index === 0 && targetGroupId === this.primaryGroupId.value && this.primaryPanelId.value && dock.getPanel(this.primaryPanelId.value)
        ? 1
        : index;
    panel.api.moveTo({ group: targetGroup, index: targetIndex });
    this.recordPanelPosition(panel);
  }

  moveToNewGroup(
    tabId: string,
    referenceGroupId: string,
    direction: TabDirection,
  ): string | undefined {
    if (this.primaryPanelId.value === tabId) return undefined;
    if (direction === "left" && referenceGroupId === this.primaryGroupId.value) return undefined;
    const dock = this.dock;
    if (!dock) return undefined;
    const panel = dock.getPanel(tabId);
    const referenceGroup = dock.getGroup(referenceGroupId);
    if (!panel || !referenceGroup) return undefined;
    const newGroup = dock.addGroup({
      referenceGroup: referenceGroupId,
      direction: this.toDockDirection(direction),
    });
    panel.api.moveTo({ group: newGroup });
    this.recordPanelPosition(panel);
    return newGroup.id;
  }

  reveal(panelId: string): void {
    const panel = this.dock?.getPanel(panelId);
    if (!panel) return;
    panel.api.setActive();
    this.revealed.value = { panelId };
    this.restorePanelFocus(panel);
  }

  close(tabId: string): void {
    if (this.primaryPanelId.value === tabId) return;
    const panel = this.dock?.getPanel(tabId);
    if (panel) {
      this.recordPanelPosition(panel);
      panel.api.close();
      return;
    }
    this.disposeTab(tabId);
  }

  closeGroup(groupId: string): void {
    this.dock?.getGroup(groupId)?.api.close();
  }

  focusGroup(groupId: string): void {
    const panel = this.dock?.getGroup(groupId)?.activePanel;
    if (panel) this.reveal(panel.id);
  }

  attach(api: DockviewApi): void {
    this.clearDock();
    this.dock = api;
    this.syncGroups();
    for (const panel of api.panels) {
      this.trackPanelFocus(panel);
    }

    this.dockDisposables.push(
      api.onDidLayoutChange(this.scheduleGroupSync),
      api.onDidActivePanelChange((panel) => {
        this.scheduleGroupSync();
        this.restorePanelFocus(panel);
      }),
      api.onDidActiveGroupChange((group) => {
        this.scheduleGroupSync();
        this.restorePanelFocus(group?.activePanel);
      }),
      api.onDidAddPanel((panel) => {
        this.trackPanelFocus(panel);
        this.enforcePrimaryPosition();
        this.scheduleGroupSync();
      }),
      api.onDidAddGroup(this.scheduleGroupSync),
      api.onDidRemoveGroup(this.scheduleGroupSync),
      api.onDidPanelPinnedChange(this.scheduleGroupSync),
      api.onWillDragPanel((event) => {
        if (this.primaryPanelId.value === event.panel.id) {
          event.nativeEvent?.preventDefault?.();
        }
      }),
      api.onWillShowOverlay((event) => this.preventPrimaryDrop(event)),
      api.onWillDrop((event) => this.preventPrimaryDrop(event)),
      api.onDidMovePanel((event) => {
        this.enforcePrimaryPosition();
        queueMicrotask(() => this.enforcePrimaryPosition());
        this.recordPanelPosition(event.panel);
        this.scheduleGroupSync();
      }),
      api.onDidRemovePanel((panel) => {
        this.recordPanelPosition(panel);
        this.untrackPanelFocus(panel.id);
        this.disposeTab(panel.id);
        this.scheduleGroupSync();
      }),
    );
  }

  private enforcePrimaryPosition(): void {
    if (this.enforcingPrimary) return;
    const primaryId = this.primaryPanelId.value;
    if (!primaryId || !this.dock) return;
    const panel = this.dock.getPanel(primaryId);
    if (!panel?.group) return;
    this.enforcingPrimary = true;
    try {
      const primaryGroup = this.dock.groups[0];
      if (primaryGroup && panel.group !== primaryGroup) {
        panel.api.moveTo({ group: primaryGroup, index: 0 });
        return;
      }
      if (panel.group.panels.indexOf(panel) > 0) {
        panel.api.moveTo({ group: panel.group, index: 0 });
      }
    } finally {
      this.enforcingPrimary = false;
    }
  }

  private preventPrimaryDrop(
    event: DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent,
  ): void {
    const primaryId = this.primaryPanelId.value;
    if (!primaryId) return;
    const transfer = event.getData();
    if (transfer?.panelId === primaryId) {
      event.preventDefault();
      return;
    }
    if (event.position !== "left") return;
    // Root drop target (group is undefined) on the left edge would place a new group before the primary group.
    if (!event.group) {
      event.preventDefault();
      return;
    }
    const primaryGroupId = this.primaryGroupId.value;
    if (!primaryGroupId || event.group.id !== primaryGroupId) {
      return;
    }
    if (event.kind !== "tab" || event.panel?.id === primaryId) {
      event.preventDefault();
    }
  }

  private trackPanelFocus(panel: IDockviewPanel): void {
    this.panelFocusListeners.get(panel.id)?.();
    const content = panel.view.content.element;
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && content.contains(event.target)) {
        this.panelFocusMemory.set(panel.id, new WeakRef(event.target));
      }
    };
    content.addEventListener("focusin", onFocusIn, { passive: true });
    this.panelFocusListeners.set(panel.id, () => {
      content.removeEventListener("focusin", onFocusIn);
    });
  }

  private untrackPanelFocus(panelId: string): void {
    this.panelFocusListeners.get(panelId)?.();
    this.panelFocusListeners.delete(panelId);
    this.panelFocusMemory.delete(panelId);
  }

  private restorePanelFocus(panel: IDockviewPanel | undefined): void {
    if (!panel) return;
    const targetId = panel.id;
    void nextTick(() => {
      const active = this.dock?.activePanel;
      if (!active || active.id !== targetId) return;
      const content = active.view.content.element;
      if (content.contains(document.activeElement)) return;
      const remembered = this.panelFocusMemory.get(targetId)?.deref();
      if (
        remembered &&
        content.contains(remembered) &&
        remembered.getClientRects().length > 0 &&
        !remembered.closest("[inert]")
      ) {
        remembered.focus({ preventScroll: true });
      }
    });
  }

  private disposeTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    this.tabs.delete(tabId);
    tab.scope.dispose();
  }

  private recordPanelPosition(panel: IDockviewPanel): void {
    const tab = this.tabs.get(panel.id);
    if (!tab || !panel.group) return;
    const index = panel.group.panels.indexOf(panel);
    if (index < 0) return;
    const next: TabPosition = { groupId: panel.group.id, index };
    const previous = this.tabMemory.positions[tab.descriptor.key];
    if (previous?.groupId === next.groupId && previous.index === next.index) return;
    this.tabMemory.positions = {
      ...this.tabMemory.positions,
      [tab.descriptor.key]: next,
    };
  }

  private resolveTabPosition(
    descriptor: TabDescriptor,
    options?: OpenTabOptions,
  ): Parameters<DockviewApi["addPanel"]>[0]["position"] {
    const dock = this.dock;
    if (!dock) return undefined;

    if (options?.groupId && dock.getGroup(options.groupId)) {
      return { referenceGroup: options.groupId, direction: "within" };
    }
    const renderer = this.getRenderer(descriptor);
    const split = options?.split;
    if (split) {
      const reference = split.referenceGroupId ? dock.getGroup(split.referenceGroupId) : dock.activeGroup;
      if (reference) {
        const below = split.belowWhenNarrowerThan !== undefined &&
          reference.api.width < split.belowWhenNarrowerThan &&
          reference.api.height >= reference.minimumHeight + tabMinimumHeight;
        return {
          referenceGroup: reference.id,
          direction: this.toDockDirection(below ? "down" : split.direction),
        };
      }
    }
    const remembered = this.tabMemory.positions[descriptor.key];
    if (remembered && dock.getGroup(remembered.groupId)) {
      const index =
        remembered.index === 0 &&
        remembered.groupId === this.primaryGroupId.value &&
        this.primaryPanelId.value &&
        dock.getPanel(this.primaryPanelId.value)
          ? 1
          : remembered.index;
      return {
        referenceGroup: remembered.groupId,
        direction: "within",
        index,
      };
    }
    if (renderer?.location === "within") {
      const anchorGroupId = this.primaryGroupId.value;
      if (anchorGroupId) {
        return { referenceGroup: anchorGroupId, direction: "within" };
      }
    }
    if (dock.activeGroup) {
      return { referenceGroup: dock.activeGroup.id, direction: "within" };
    }
    return undefined;
  }

  private toDockDirection(direction: TabDirection): "left" | "right" | "above" | "below" {
    return direction === "up" ? "above" : direction === "down" ? "below" : direction;
  }
}
