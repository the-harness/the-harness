import { createDescriptor, CurrentScope, inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { UiStorageService } from "@harness/ui-storage";
import { ExtensibleVariants, type VariantConstructor } from "@harness/variants";
import type { DockviewApi, IDockviewPanel, SerializedDockview } from "dockview-vue";
import {
  computed,
  effectScope,
  getCurrentScope,
  markRaw,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  watch,
  watchSyncEffect,
  type ComputedRef,
  type ShallowRef,
} from "vue";
import { z } from "zod";
import { TabFocusTracker } from "./focus.ts";
import {
  buildGroupSnapshots,
  parseRestorablePanels,
  preventPrimaryDrop,
  resolveTabPosition,
  TAB_MINIMUM_HEIGHT,
  toDockDirection,
} from "./layout.ts";
import { createTabMenu, createTabMoveMenu } from "./menus.ts";
import {
  DegradedTabDescriptor,
  PRIMARY_PANEL_ID,
  TabContext,
  TabDescriptor,
  type OpenTabOptions,
  type PrimaryViewMatch,
  type PrimaryViewTarget,
  type TabDirection,
  type TabGroupSnapshot,
  type TabInstance,
  type TabPosition,
  type TabRenderer,
  type TabsHooks,
} from "./types.ts";

export class UiTabsService {
  readonly hooks: TabsHooks = {
    titleActions: new HookSlot(),
    primaryView: new HookSlot(),
  };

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
  private readonly focus = new TabFocusTracker();
  private dock: DockviewApi | undefined;
  private dockGeneration = 0;
  private readonly tabOptions = new WeakMap<TabInstance, OpenTabOptions | undefined>();
  private dockDisposables: Array<{ dispose(): void }> = [];
  readonly primaryGroupId: ComputedRef<string | undefined> = computed(() => {
    void this.groupSnapshots.value;
    return this.dock?.getPanel(PRIMARY_PANEL_ID)?.group.id || this.dock?.groups[0]?.id;
  });
  readonly primaryTarget: ShallowRef<PrimaryViewTarget | undefined> = shallowRef(undefined);
  readonly primaryView: ComputedRef<PrimaryViewMatch | undefined> = computed(() =>
    this.hooks.primaryView.run(this.primaryTarget.value, () => undefined),
  );
  private enforcingPrimary = false;
  private tabCounter = 0;
  private groupSyncQueued = false;

  constructor() {
    watch(this.primaryView, (match) => {
      this.dock?.getPanel(PRIMARY_PANEL_ID)?.api.setTitle?.(match?.title ?? "Welcome");
    });
    onScopeDispose(() => {
      this.clearDock();
      this.groupSnapshots.value = [];
      const errors: unknown[] = [];
      for (const tabId of [...this.tabs.keys()]) {
        try {
          this.disposeTab(tabId);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "Failed to dispose tab scopes");
    });
  }

  private clearDock(): void {
    this.dockGeneration++;
    this.groupSyncQueued = false;
    this.dock = undefined;
    this.dockDisposables.forEach((disposable) => disposable.dispose());
    this.dockDisposables = [];
    this.focus.clear();
  }

  private syncGroups(): void {
    for (const group of this.dock?.groups ?? []) {
      for (const panel of group.panels) this.recordPanelPosition(panel);
    }
    this.groupSnapshots.value = buildGroupSnapshots(this.dock, this.tabs);
  }

  private scheduleGroupSync = (): void => {
    if (this.groupSyncQueued) return;
    this.groupSyncQueued = true;
    const generation = this.dockGeneration;
    queueMicrotask(() => {
      if (generation !== this.dockGeneration) return;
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

  openPrimary(kind?: string, id?: string): void {
    if (kind !== undefined) {
      this.primaryTarget.value = { kind, id };
    }
    const dock = this.dock;
    if (!dock) return;
    if (!dock.getPanel(PRIMARY_PANEL_ID)) {
      const primaryGroup = dock.groups[0];
      dock.addPanel({
        id: PRIMARY_PANEL_ID,
        title: this.primaryView.value?.title ?? "Welcome",
        component: "extension",
        params: { panelId: PRIMARY_PANEL_ID },
        position: primaryGroup
          ? { referenceGroup: primaryGroup.id, direction: "within", index: 0 }
          : undefined,
        minimumWidth: 300,
        minimumHeight: TAB_MINIMUM_HEIGHT,
      });
    }
    this.reveal(PRIMARY_PANEL_ID);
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

  groupBounds(groupId: string): { left: number; top: number } | undefined {
    const bounds = this.dock?.getGroup(groupId)?.element.getBoundingClientRect();
    return bounds && { left: bounds.left, top: bounds.top };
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
    const tab = this.createTabInstance(tabId, descriptor, {
      title: descriptor.defaultTitle,
      pinned: options?.pinned ?? descriptor.pinned,
      options,
    });

    this.mountTab(tab, options);

    return tab;
  }

  updateDescriptor(tabId: string, nextDescriptor: TabDescriptor): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const previousKey = tab.descriptor.key;
    (tab as { descriptor: TabDescriptor }).descriptor = nextDescriptor;
    const nextKey = nextDescriptor.key;
    if (previousKey !== nextKey) {
      const remembered = this.tabMemory.positions[previousKey];
      if (remembered !== undefined) {
        const { [previousKey]: _, ...rest } = this.tabMemory.positions;
        this.tabMemory.positions = {
          ...rest,
          [nextKey]: remembered,
        };
      }
    }
    const panel = this.dock?.getPanel(tabId);
    if (panel) {
      panel.api.updateParameters({
        tabId,
        input: ExtensibleVariants.serialize(nextDescriptor),
      });
      this.recordPanelPosition(panel);
    }
    this.scheduleGroupSync();
  }

  restoreFromLayout(layout: SerializedDockview, knownPanelIds: ReadonlySet<string>): boolean {
    const dock = this.dock;
    if (!dock || this.tabs.size > 0) return false;

    const pending = parseRestorablePanels(layout, knownPanelIds, (descriptor) =>
      Boolean(this.getRenderer(descriptor)),
    );
    if (!pending) return false;

    const previousCounter = this.tabCounter;
    const createdIds: string[] = [];
    for (const entry of pending) {
      const match = /^tab-(\d+)$/.exec(entry.tabId);
      if (match) {
        const num = Number(match[1]);
        if (num > this.tabCounter) this.tabCounter = num;
      }
      this.createTabInstance(entry.tabId, entry.descriptor, {
        title: entry.title,
        pinned: entry.descriptor.pinned,
      });
      createdIds.push(entry.tabId);
    }

    try {
      dock.fromJSON(layout);
    } catch (error) {
      this.tabCounter = previousCounter;
      for (const tabId of createdIds) this.disposeTab(tabId);
      throw error;
    }

    for (const tabId of createdIds) {
      const panel = dock.getPanel(tabId);
      if (!panel) {
        this.disposeTab(tabId);
        continue;
      }
      const tab = this.tabs.get(tabId);
      if (tab) tab.pinned = Boolean(panel.api.isPinned || tab.pinned);
    }

    this.enforcePrimaryPosition();
    this.syncGroups();
    return true;
  }

  replaceLayout(
    layout: SerializedDockview | undefined,
    knownPanelIds: ReadonlySet<string>,
  ): boolean {
    const dock = this.dock;
    if (!dock) return false;

    const primaryPanel = dock.getPanel(PRIMARY_PANEL_ID);
    const targetPanelIds =
      layout?.panels && typeof layout.panels === "object" ? Object.keys(layout.panels) : [];
    const targetIsPrimaryOnly =
      targetPanelIds.length === 0 ||
      (targetPanelIds.length === 1 && targetPanelIds[0] === PRIMARY_PANEL_ID);

    if (primaryPanel && targetIsPrimaryOnly) {
      let changed = false;
      for (const tabId of [...this.tabs.keys()]) {
        this.focus.untrack(tabId);
        this.disposeTab(tabId);
        changed = true;
      }
      for (const panel of [...dock.panels]) {
        if (panel.id === PRIMARY_PANEL_ID) continue;
        panel.api.close();
        changed = true;
      }
      if (!primaryPanel.api.isActive) {
        primaryPanel.api.setActive();
        changed = true;
      }
      if (changed) this.syncGroups();
      return targetPanelIds.length === 1;
    }

    for (const tabId of [...this.tabs.keys()]) {
      this.focus.untrack(tabId);
      this.disposeTab(tabId);
    }
    dock.clear();

    if (!layout) {
      this.syncGroups();
      return false;
    }

    try {
      const restored = this.restoreFromLayout(layout, knownPanelIds);
      if (!restored) {
        dock.clear();
        this.syncGroups();
      }
      return restored;
    } catch {
      dock.clear();
      this.syncGroups();
      return false;
    }
  }

  private createTabInstance<T extends TabDescriptor>(
    tabId: string,
    descriptor: T,
    init: { readonly title: string; readonly pinned: boolean; readonly options?: OpenTabOptions },
  ): TabInstance<T> {
    const scope = this.parentScope.createChild({ id: `tab:${tabId}` });
    const tab: TabInstance<T> = shallowReactive({
      tabId,
      descriptor,
      scope,
      title: init.title,
      dirty: false,
      pinned: init.pinned,
    });
    scope.provide(TabContext, createDescriptor(TabContext, tab));
    this.tabOptions.set(tab, init.options);
    this.tabs.set(tabId, tab);

    scope.run(() => {
      watchSyncEffect(() => {
        const title = tab.title;
        this.dock?.getPanel(tabId)?.api.setTitle?.(title);
      });
    });

    return tab;
  }

  private mountTab(tab: TabInstance, options?: OpenTabOptions): void {
    const { tabId } = tab;
    const dock = this.dock;
    if (dock) {
      const position = resolveTabPosition(
        dock,
        tab.descriptor,
        this.tabMemory.positions,
        this.primaryGroupId.value,
        options,
      );
      dock.addPanel({
        id: tabId,
        title: tab.title,
        component: "extension",
        params: {
          tabId,
          input: ExtensibleVariants.serialize(tab.descriptor),
        },
        position,
        inactive: options?.preserveFocus,
        renderer: options?.keepMounted ? "always" : undefined,
        minimumWidth: 200,
        minimumHeight: TAB_MINIMUM_HEIGHT,
      });
      if (!options?.preserveFocus) this.reveal(tabId);
    }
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
      direction: toDockDirection(direction),
    });

    if (options?.copyActiveTab && sourceGroup.activePanel) {
      const activeTab = this.tabs.get(sourceGroup.activePanel.id);
      if (activeTab && !(activeTab.descriptor instanceof DegradedTabDescriptor)) {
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
    if (tabId === PRIMARY_PANEL_ID) return;
    const dock = this.dock;
    if (!dock) return;
    const panel = dock.getPanel(tabId);
    const targetGroup = dock.groups.find((group) => group.id === targetGroupId);
    if (!panel || !targetGroup) return;
    const targetIndex =
      index === 0 &&
      targetGroupId === this.primaryGroupId.value &&
      dock.getPanel(PRIMARY_PANEL_ID)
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
    if (tabId === PRIMARY_PANEL_ID) return undefined;
    if (direction === "left" && referenceGroupId === this.primaryGroupId.value) return undefined;
    const dock = this.dock;
    if (!dock) return undefined;
    const panel = dock.getPanel(tabId);
    const referenceGroup = dock.getGroup(referenceGroupId);
    if (!panel || !referenceGroup) return undefined;
    const newGroup = dock.addGroup({
      referenceGroup: referenceGroupId,
      direction: toDockDirection(direction),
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
    if (tabId === PRIMARY_PANEL_ID) return;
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

  attach(api: DockviewApi): () => void {
    this.clearDock();
    this.dock = api;
    const generation = this.dockGeneration;
    const guard =
      <T>(callback: (event: T) => void) =>
      (event: T) => {
        if (generation === this.dockGeneration) callback(event);
      };
    this.enforcePrimaryPosition();
    api.getPanel(PRIMARY_PANEL_ID)?.api.setTitle?.(this.primaryView.value?.title ?? "Welcome");
    this.syncGroups();
    for (const panel of api.panels) {
      this.focus.track(panel);
    }

    this.dockDisposables.push(
      api.onDidLayoutChange(guard(this.scheduleGroupSync)),
      api.onDidActivePanelChange(
        guard((panel) => {
          this.scheduleGroupSync();
          this.restorePanelFocus(panel);
        }),
      ),
      api.onDidActiveGroupChange(
        guard((group) => {
          this.scheduleGroupSync();
          this.restorePanelFocus(group?.activePanel);
        }),
      ),
      api.onDidAddPanel(
        guard((panel) => {
          this.focus.track(panel);
          this.enforcePrimaryPosition();
          this.scheduleGroupSync();
        }),
      ),
      api.onDidAddGroup(guard(this.scheduleGroupSync)),
      api.onDidRemoveGroup(guard(this.scheduleGroupSync)),
      api.onDidPanelPinnedChange(guard(this.scheduleGroupSync)),
      api.onWillDragPanel(
        guard((event) => {
          if (event.panel.id === PRIMARY_PANEL_ID) {
            event.nativeEvent?.preventDefault?.();
          }
        }),
      ),
      api.onWillShowOverlay(
        guard((event) =>
          preventPrimaryDrop(event, this.primaryGroupId.value),
        ),
      ),
      api.onWillDrop(
        guard((event) =>
          preventPrimaryDrop(event, this.primaryGroupId.value),
        ),
      ),
      api.onDidMovePanel(
        guard((event) => {
          this.enforcePrimaryPosition();
          queueMicrotask(() => {
            if (generation === this.dockGeneration) this.enforcePrimaryPosition();
          });
          this.recordPanelPosition(event.panel);
          this.scheduleGroupSync();
        }),
      ),
      api.onDidRemovePanel(
        guard((panel) => {
          this.recordPanelPosition(panel);
          this.focus.untrack(panel.id);
          this.disposeTab(panel.id);
          this.scheduleGroupSync();
        }),
      ),
    );
    for (const tab of this.tabs.values()) {
      if (!api.getPanel(tab.tabId)) this.mountTab(tab, this.tabOptions.get(tab));
    }
    this.enforcePrimaryPosition();
    this.syncGroups();
    return () => {
      if (generation !== this.dockGeneration) return;
      this.clearDock();
      this.groupSnapshots.value = [];
    };
  }

  private enforcePrimaryPosition(): void {
    if (this.enforcingPrimary || !this.dock) return;
    const panel = this.dock.getPanel(PRIMARY_PANEL_ID);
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

  private restorePanelFocus(panel: IDockviewPanel | undefined): void {
    const generation = this.dockGeneration;
    this.focus.restore(
      panel,
      () => this.dock?.activePanel,
      () => generation === this.dockGeneration,
    );
  }

  private disposeTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    this.tabs.delete(tabId);
    tab.scope.dispose();
  }

  private recordPanelPosition(panel: IDockviewPanel): void {
    const tab = this.tabs.get(panel.id);
    if (!tab || !panel.group || tab.descriptor instanceof DegradedTabDescriptor) return;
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
}
