import { createDescriptor, CurrentScope, inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { ViewTitleAction } from "@harness/ui-components-view";
import { TabWithSeedSync, UiStorageService } from "@harness/ui-storage";
import { ExtensibleVariants, type VariantConstructor } from "@harness/variants";
import type { DockviewApi, IDockviewPanel } from "dockview-vue";
import {
  computed,
  effectScope,
  getCurrentScope,
  markRaw,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  toValue,
  watch,
  watchSyncEffect,
  type ComputedRef,
} from "vue";
import { z } from "zod";
import { TabFocusTracker } from "./focus.ts";
import {
  buildGroupSnapshots,
  countPrimaryPanels,
  preventPrimaryDrop,
  resolveTabPosition,
  TAB_MINIMUM_HEIGHT,
  toDockDirection,
} from "./layout.ts";
import { createTabMenu, createTabMoveMenu } from "./menus.ts";
import {
  DegradedTabDescriptor,
  TabContext,
  TabDescriptor,
  type OpenPrimaryTabOptions,
  type OpenTabOptions,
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
    when: new HookSlot(),
  };

  readonly moveMenu = createTabMoveMenu(this, (id) => this.dock?.getPanel(id));
  readonly menu = createTabMenu(this, (id) => this.dock?.getPanel(id), this.moveMenu);

  readonly tabs = shallowReactive(new Map<string, TabInstance>());
  private readonly groupSnapshots = shallowRef<readonly TabGroupSnapshot[]>([]);
  readonly groups = computed(() => this.groupSnapshots.value);
  readonly revealed = shallowRef<{ readonly panelId: string }>();

  private readonly parentScope = inject(CurrentScope);
  private readonly storage = inject(UiStorageService);
  private readonly tabMemory = this.storage.use(
    "core:ui-workbench:tab-positions",
    {
      positions: z
        .record(z.string(), z.object({ groupId: z.string(), index: z.number() }))
        .default({}),
    },
    new TabWithSeedSync(),
  );
  private readonly renderers = shallowReactive(
    new Map<VariantConstructor<any>, { readonly renderer: TabRenderer<any> }>(),
  );
  private readonly focus = new TabFocusTracker();
  private dock: DockviewApi | undefined;
  private dockGeneration = 0;
  private readonly tabOptions = new WeakMap<TabInstance, OpenTabOptions | undefined>();
  private readonly hidingTabs = new Set<string>();
  private readonly activeDockPanelId = shallowRef<string | undefined>(undefined);
  private readonly activeExclusiveTabId = shallowRef<string | undefined>(undefined);
  private dockDisposables: Array<{ dispose(): void }> = [];
  readonly activeTab: ComputedRef<TabInstance | undefined> = computed(() => {
    const exclusiveId = this.activeExclusiveTabId.value;
    if (exclusiveId) {
      const exclusive = this.tabs.get(exclusiveId);
      if (exclusive?.exclusive && exclusive.visible) return exclusive;
    }
    const panelId = this.activeDockPanelId.value;
    return panelId ? this.tabs.get(panelId) : undefined;
  });
  readonly primaryGroupId: ComputedRef<string | undefined> = computed(() => {
    void this.groupSnapshots.value;
    if (!this.dock) return undefined;
    for (const tab of this.tabs.values()) {
      if (tab.primary && !tab.exclusive) {
        const groupId = this.dock.getPanel(tab.tabId)?.group.id;
        if (groupId) return groupId;
      }
    }
    return this.dock.groups[0]?.id;
  });
  private enforcingPrimary = false;
  private tabCounter = 0;
  private groupSyncQueued = false;

  constructor() {
    onScopeDispose(() => {
      this.clearDock();
      this.groupSnapshots.value = [];
      this.activeExclusiveTabId.value = undefined;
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
    this.activeDockPanelId.value = undefined;
    this.dockDisposables.forEach((disposable) => disposable.dispose());
    this.dockDisposables = [];
    this.focus.clear();
  }

  private syncGroups(): void {
    for (const group of this.dock?.groups ?? []) {
      for (const panel of group.panels) this.recordPanelPosition(panel);
    }
    this.activeDockPanelId.value = this.dock?.activePanel?.id;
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
    if (this.renderers.has(descriptor)) {
      throw new Error(`Tab renderer for '${descriptor.name}' is already registered`);
    }
    const registration = { renderer: markRaw(renderer) };
    onScopeDispose(() => {
      if (this.renderers.get(descriptor) === registration) {
        this.renderers.delete(descriptor);
      }
    });
    this.renderers.set(descriptor, registration);
  }

  private readonly initialized = new WeakMap<TabInstance, Set<string>>();

  runOnce(tab: TabInstance<any>, key: string, fn: () => void): void {
    let keys = this.initialized.get(tab);
    if (keys === undefined) {
      keys = new Set();
      this.initialized.set(tab, keys);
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
    const group = this.dock?.groups.find((group) => group.id === groupId);
    const bounds = group?.element.getBoundingClientRect();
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

  titleActions(panelId: string | undefined): ViewTitleAction[] {
    const tab = panelId ? this.tabs.get(panelId) : undefined;
    const base = (tab ? this.getRenderer(tab.descriptor)?.titleActions : undefined) ?? [];
    return [...base, ...this.hooks.titleActions.run(tab?.descriptor, () => [])];
  }

  open<T extends TabDescriptor>(descriptor: T, options?: OpenTabOptions): TabInstance<T> {
    if (options?.reuseExisting !== false) {
      for (const existing of this.tabs.values()) {
        if (!existing.primary && existing.descriptor.key === descriptor.key) {
          if (existing.visible && !options?.preserveFocus) this.reveal(existing.tabId);
          return existing as TabInstance<T>;
        }
      }
    }

    const tabId = `tab-${++this.tabCounter}`;
    const resolvedWhen = options?.when ?? this.hooks.when.run(descriptor, () => undefined);
    const resolvedOptions =
      resolvedWhen !== undefined && options?.when === undefined
        ? { ...options, when: resolvedWhen }
        : options;
    const tab = this.createTabInstance(tabId, descriptor, {
      title: descriptor.defaultTitle,
      pinned: resolvedOptions?.pinned ?? descriptor.pinned,
      primary: false,
      exclusive: false,
      options: resolvedOptions,
    });

    this.mountTab(tab, resolvedOptions);

    return tab;
  }

  openPrimary<T extends TabDescriptor>(
    id: string,
    descriptor: T,
    options?: OpenPrimaryTabOptions,
  ): TabInstance<T> {
    const existing = this.tabs.get(id);
    if (existing) {
      if (existing.descriptor !== descriptor) {
        this.updateDescriptor(existing.tabId, descriptor);
      }
      if (existing.visible && !options?.preserveFocus) {
        this.reveal(existing.tabId);
      }
      return existing as TabInstance<T>;
    }

    const resolvedOptions: OpenTabOptions | undefined = options
      ? {
          preserveFocus: options.preserveFocus,
          keepMounted: options.keepMounted,
          when: options.when,
        }
      : undefined;
    const tab = this.createTabInstance(id, descriptor, {
      title: descriptor.defaultTitle,
      pinned: false,
      primary: true,
      exclusive: Boolean(options?.exclusive),
      options: resolvedOptions,
    });

    if (tab.exclusive) {
      if (tab.visible && !options?.preserveFocus) {
        this.activeExclusiveTabId.value = tab.tabId;
        this.revealed.value = { panelId: tab.tabId };
      }
    } else {
      this.mountTab(tab, resolvedOptions);
    }

    return tab;
  }

  updateDescriptor(tabId: string, nextDescriptor: TabDescriptor): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const previousKey = tab.descriptor.key;
    const previousDefaultTitle = tab.descriptor.defaultTitle;
    (tab as { descriptor: TabDescriptor }).descriptor = nextDescriptor;
    const nextKey = nextDescriptor.key;
    if (previousKey !== nextKey || tab.title === previousDefaultTitle) {
      tab.title = nextDescriptor.defaultTitle;
    }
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

  private createTabInstance<T extends TabDescriptor>(
    tabId: string,
    descriptor: T,
    init: {
      readonly title: string;
      readonly pinned: boolean;
      readonly primary: boolean;
      readonly exclusive: boolean;
      readonly options?: OpenTabOptions;
    },
  ): TabInstance<T> {
    const scope = this.parentScope.createChild({ id: `tab:${tabId}` });
    const when = init.options?.when;
    const initialVisible = when === undefined ? true : Boolean(toValue(when));
    const tab = shallowReactive({
      tabId,
      descriptor,
      scope,
      title: init.title,
      dirty: false,
      pinned: init.pinned,
      visible: initialVisible,
      primary: init.primary,
      exclusive: init.exclusive,
    }) as TabInstance<T>;
    scope.provide(TabContext, createDescriptor(TabContext, tab));
    this.tabOptions.set(tab, init.options);
    this.tabs.set(tabId, tab);

    scope.run(() => {
      watchSyncEffect(() => {
        const title = tab.title;
        this.dock?.getPanel(tabId)?.api.setTitle?.(title);
      });
      if (when !== undefined) {
        watch(
          () => Boolean(toValue(when)),
          (nextVisible) => {
            this.setTabVisibility(tab, nextVisible);
          },
        );
      }
    });

    return tab;
  }

  private setTabVisibility(tab: TabInstance, nextVisible: boolean): void {
    if (tab.visible === nextVisible) return;
    (tab as { visible: boolean }).visible = nextVisible;
    if (tab.exclusive) {
      if (nextVisible) {
        this.activeExclusiveTabId.value = tab.tabId;
        this.revealed.value = { panelId: tab.tabId };
      } else if (this.activeExclusiveTabId.value === tab.tabId) {
        this.activeExclusiveTabId.value = undefined;
      }
      return;
    }
    const dock = this.dock;
    if (!dock) return;
    if (nextVisible) {
      if (!dock.getPanel(tab.tabId)) {
        const opts = this.tabOptions.get(tab);
        this.mountTab(tab, opts ? { ...opts, preserveFocus: true } : { preserveFocus: true });
      }
    } else {
      const panel = dock.getPanel(tab.tabId);
      if (panel) {
        this.recordPanelPosition(panel);
        this.hidingTabs.add(tab.tabId);
        try {
          panel.api.close();
        } finally {
          this.hidingTabs.delete(tab.tabId);
        }
      }
    }
  }

  private mountTab(tab: TabInstance, options?: OpenTabOptions): void {
    if (!tab.visible || tab.exclusive) return;
    const { tabId } = tab;
    const dock = this.dock;
    if (dock) {
      const position = resolveTabPosition(
        dock,
        tab.descriptor,
        this.tabMemory.positions,
        this.primaryGroupId.value,
        this.tabs,
        options,
        tab.primary,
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
        minimumWidth: tab.primary ? 300 : 200,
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
    if (this.tabs.get(tabId)?.primary) return;
    const dock = this.dock;
    if (!dock) return;
    const panel = dock.getPanel(tabId);
    const targetGroup = dock.groups.find((group) => group.id === targetGroupId);
    if (!panel || !targetGroup) return;
    const minIndex =
      targetGroupId === this.primaryGroupId.value
        ? countPrimaryPanels(targetGroup, this.tabs)
        : 0;
    const targetIndex = index !== undefined ? Math.max(index, minIndex) : index;
    panel.api.moveTo({ group: targetGroup, index: targetIndex });
    this.recordPanelPosition(panel);
  }

  moveToNewGroup(
    tabId: string,
    referenceGroupId: string,
    direction: TabDirection,
  ): string | undefined {
    if (this.tabs.get(tabId)?.primary) return undefined;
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

  reveal(panelId: string, options?: { preserveFocus?: boolean }): void {
    const tab = this.tabs.get(panelId);
    if (tab?.exclusive) {
      if (!tab.visible) return;
      this.activeExclusiveTabId.value = tab.tabId;
      this.revealed.value = { panelId: tab.tabId };
      return;
    }
    if (!options?.preserveFocus) {
      this.activeExclusiveTabId.value = undefined;
    }
    const panel = this.dock?.getPanel(panelId);
    if (!panel) return;
    if (options?.preserveFocus) {
      panel.group.model.openPanel(panel, { skipSetGroupActive: true });
      this.scheduleGroupSync();
    } else {
      panel.api.setActive();
      this.activeDockPanelId.value = panel.id;
    }
    this.revealed.value = { panelId };
    if (!options?.preserveFocus) this.restorePanelFocus(panel);
  }

  close(tabId: string): void {
    if (this.tabs.get(tabId)?.primary) return;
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
    this.syncGroups();
    for (const panel of api.panels) {
      this.focus.track(panel);
    }

    if (typeof document !== "undefined") {
      this.dockDisposables.push({
        dispose: this.focus.watchTabClicks(
          document,
          () => this.dock?.activePanel,
          () => generation === this.dockGeneration,
        ),
      });
    }
    const isPrimaryPanel = (id: string) => Boolean(this.tabs.get(id)?.primary);
    this.dockDisposables.push(
      api.onDidLayoutChange(guard(this.scheduleGroupSync)),
      api.onDidActivePanelChange(
        guard(({ panel }) => {
          this.activeDockPanelId.value = panel?.id;
          this.scheduleGroupSync();
          this.restorePanelFocus(panel);
        }),
      ),
      api.onDidActiveGroupChange(
        guard((group) => {
          this.activeDockPanelId.value = group?.activePanel?.id;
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
          if (isPrimaryPanel(event.panel.id)) {
            event.nativeEvent?.preventDefault?.();
          }
        }),
      ),
      api.onWillShowOverlay(
        guard((event) =>
          preventPrimaryDrop(event, this.primaryGroupId.value, isPrimaryPanel),
        ),
      ),
      api.onWillDrop(
        guard((event) =>
          preventPrimaryDrop(event, this.primaryGroupId.value, isPrimaryPanel),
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
          if (!this.hidingTabs.has(panel.id)) {
            this.disposeTab(panel.id);
          }
          this.scheduleGroupSync();
        }),
      ),
    );
    for (const tab of this.tabs.values()) {
      if (tab.visible && !tab.exclusive && !api.getPanel(tab.tabId)) {
        this.mountTab(tab, this.tabOptions.get(tab));
      }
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
    const primaryGroup = this.dock.groups[0];
    if (!primaryGroup) return;
    this.enforcingPrimary = true;
    try {
      let targetIndex = 0;
      for (const tab of this.tabs.values()) {
        if (!tab.primary || tab.exclusive) continue;
        const panel = this.dock.getPanel(tab.tabId);
        if (!panel?.group) continue;
        if (panel.group !== primaryGroup || panel.group.panels.indexOf(panel) !== targetIndex) {
          panel.api.moveTo({ group: primaryGroup, index: targetIndex });
        }
        targetIndex++;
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
    if (this.activeExclusiveTabId.value === tabId) {
      this.activeExclusiveTabId.value = undefined;
    }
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
