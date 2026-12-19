import { resolve } from "node:path";
import type { DockviewApi, SerializedDockview } from "dockview-vue";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");
type TabsModule = typeof import("../../packages/ui-tabs/src/index.ts");
type TabsInternalModule = typeof import("../../packages/ui-tabs/src/types.ts");
type ReactivityModule = typeof import("../../apps/web/src/reactivity.ts");
type ChatTabModule = typeof import("../../packages/ui-chat-workbench/src/tabs/ChatTab.ts");
type VariantsModule = typeof import("../../packages/variants/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let storage: StorageModule;
let tabsMod: TabsModule;
let tabsInternal: TabsInternalModule;
let vue: ReactivityModule;
let chatTab: ChatTabModule;
let variants: VariantsModule;

const reactivityEntry = resolve(process.cwd(), "apps/web/src/reactivity.ts");

beforeAll(async () => {
  harness = await createHarnessModules({
    aliases: [{ find: /^reactivity$/, replacement: reactivityEntry }],
  });
  [di, storage, tabsMod, tabsInternal, vue, chatTab, variants] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<TabsModule>("/packages/ui-tabs/src/index.ts"),
    harness.load<TabsInternalModule>("/packages/ui-tabs/src/types.ts"),
    harness.load<ReactivityModule>("reactivity"),
    harness.load<ChatTabModule>("/packages/ui-chat-workbench/src/tabs/ChatTab.ts"),
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness?.close();
});

function createMockDock() {
  const panels = new Map<string, any>();
  const groups = [{ id: "group-1", panels: [] as any[], activePanel: undefined as any }];

  const api = {
    groups,
    get panels() {
      return [...panels.values()];
    },
    get activeGroup() {
      return groups[0];
    },
    get activePanel() {
      return groups[0]!.activePanel;
    },
    getPanel: (id: string) => panels.get(id),
    getGroup: (id: string) => groups.find((g) => g.id === id),
    addPanel: vi.fn((opts: any) => {
      const panel = {
        id: opts.id,
        group: groups[0],
        api: {
          setTitle: vi.fn(),
          setActive: vi.fn(() => {
            groups[0]!.activePanel = panel;
          }),
          close: vi.fn(),
          isPinned: Boolean(opts.pinned),
          moveTo: vi.fn(),
          updateParameters: vi.fn((nextParams: Record<string, unknown>) => {
            panel.params = { ...panel.params, ...nextParams };
          }),
        },
        params: opts.params,
        view: {
          content: {
            element: {
              addEventListener: vi.fn(),
              removeEventListener: vi.fn(),
              contains: () => false,
            },
          },
        },
      };
      panels.set(opts.id, panel);
      groups[0]!.panels.push(panel);
      if (!opts.inactive) groups[0]!.activePanel = panel;
      return panel;
    }),
    fromJSON: vi.fn((layout: SerializedDockview) => {
      for (const entry of Object.values(layout.panels)) {
        api.addPanel({ id: entry.id, title: entry.title, params: entry.params });
      }
    }),
    onDidLayoutChange: () => ({ dispose() {} }),
    onDidActivePanelChange: () => ({ dispose() {} }),
    onDidActiveGroupChange: () => ({ dispose() {} }),
    onDidAddPanel: () => ({ dispose() {} }),
    onDidAddGroup: () => ({ dispose() {} }),
    onDidRemoveGroup: () => ({ dispose() {} }),
    onDidPanelPinnedChange: () => ({ dispose() {} }),
    onWillDragPanel: () => ({ dispose() {} }),
    onWillShowOverlay: () => ({ dispose() {} }),
    onWillDrop: () => ({ dispose() {} }),
    onDidMovePanel: () => ({ dispose() {} }),
    onDidRemovePanel: () => ({ dispose() {} }),
  };

  return api as unknown as DockviewApi & { fromJSON: ReturnType<typeof vi.fn> };
}

describe("UiTabsService.restoreFromLayout", () => {
  it("restores static panels and dynamic ChatTabDescriptor tabs and advances tabCounter", async () => {
    const root = di.Scope.createRoot();
    root.provideAll([storage.UiStorageService, tabsMod.UiTabsService]);
    await root.ready();

    const tabs = root.get(tabsMod.UiTabsService);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({
        descriptor: chatTab.ChatTabDescriptor,
        component: {} as never,
      });
    });

    const dock = createMockDock();
    tabs.attach(dock);

    const sessionId = brand<SessionId>("session-turn-1");
    const savedLayout = {
      grid: { root: { type: "branch", data: [] }, width: 800, height: 600, orientation: "HORIZONTAL" },
      panels: {
        primary: {
          id: "primary",
          contentComponent: "extension",
          title: "Renamed Demo Chat",
          params: { panelId: "primary" },
        },
        settings: {
          id: "settings",
          contentComponent: "extension",
          title: "Settings",
          params: { panelId: "settings" },
        },
        "tab-3": {
          id: "tab-3",
          contentComponent: "extension",
          title: "Turn 1: Hello",
          params: {
            tabId: "tab-3",
            input: variants.ExtensibleVariants.serialize(
              chatTab.ChatTabDescriptor.create({ sessionId }),
            ),
          },
        },
      },
      activeGroup: "group-1",
    } as unknown as SerializedDockview;

    const restored = tabs.restoreFromLayout(savedLayout, new Set(["primary", "settings"]));
    expect(restored).toBe(true);
    expect(dock.fromJSON).toHaveBeenCalledTimes(1);
    expect(tabs.tabs.size).toBe(1);
    const tab = tabs.get("tab-3");
    expect(tab?.title).toBe("Turn 1: Hello");
    expect(tab?.descriptor).toBeInstanceOf(chatTab.ChatTabDescriptor);
    expect((tab?.descriptor as InstanceType<ChatTabModule["ChatTabDescriptor"]>).sessionId).toBe(
      sessionId,
    );

    const next = tabs.open(
      chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("session-turn-2") }),
    );
    expect(next.tabId).toBe("tab-4");

    uiScope.stop();
    root.dispose();
  });

  it("degrades only broken or unknown panels per-panel instead of discarding valid workspace tabs", async () => {
    const root = di.Scope.createRoot();
    root.provideAll([storage.UiStorageService, tabsMod.UiTabsService]);
    await root.ready();

    const tabs = root.get(tabsMod.UiTabsService);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({
        descriptor: chatTab.ChatTabDescriptor,
        component: {} as never,
      });
    });

    const dock = createMockDock();
    tabs.attach(dock);

    const validSessionId = brand<SessionId>("session-valid");
    const mixedLayout = {
      grid: { root: { type: "branch", data: [] }, width: 800, height: 600, orientation: "HORIZONTAL" },
      panels: {
        primary: { id: "primary", contentComponent: "extension", params: { panelId: "primary" } },
        "tab-1": {
          id: "tab-1",
          contentComponent: "extension",
          title: "Legacy Broken Tab",
          params: { tabId: "tab-1", input: { $variants: ["harness:web:file-editor@2"] } },
        },
        "tab-2": {
          id: "tab-2",
          contentComponent: "extension",
          title: "Valid Chat",
          params: {
            tabId: "tab-2",
            input: variants.ExtensibleVariants.serialize(
              chatTab.ChatTabDescriptor.create({ sessionId: validSessionId }),
            ),
          },
        },
      },
    } as unknown as SerializedDockview;

    expect(tabs.restoreFromLayout(mixedLayout, new Set(["primary"]))).toBe(true);
    expect(dock.fromJSON).toHaveBeenCalledTimes(1);
    expect(tabs.tabs.size).toBe(2);

    const degraded = tabs.get("tab-1");
    expect("DegradedTabDescriptor" in tabsMod).toBe(false);
    expect(degraded?.descriptor).toBeInstanceOf(tabsInternal.DegradedTabDescriptor);
    expect(degraded?.title).toBe("Legacy Broken Tab");
    expect((degraded!.descriptor as InstanceType<TabsInternalModule["DegradedTabDescriptor"]>).reason).toBeTruthy();

    const valid = tabs.get("tab-2");
    expect(valid?.descriptor).toBeInstanceOf(chatTab.ChatTabDescriptor);
    expect((valid!.descriptor as InstanceType<ChatTabModule["ChatTabDescriptor"]>).sessionId).toBe(
      validSessionId,
    );

    expect(tabs.restoreFromLayout({} as unknown as SerializedDockview, new Set(["primary"]))).toBe(false);

    uiScope.stop();
    root.dispose();
  });

  it("updates tab descriptor, Dockview params, layout listeners, and tabMemory keys via updateDescriptor", async () => {
    const root = di.Scope.createRoot();
    root.provideAll([storage.UiStorageService, tabsMod.UiTabsService]);
    await root.ready();

    const tabs = root.get(tabsMod.UiTabsService);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({
        descriptor: chatTab.ChatTabDescriptor,
        component: {} as never,
      });
    });

    const dock = createMockDock();
    tabs.attach(dock);

    const oldSessionId = brand<SessionId>("session-old");
    const newSessionId = brand<SessionId>("session-new");
    const tab = tabs.open(chatTab.ChatTabDescriptor.create({ sessionId: oldSessionId }));
    const oldKey = tab.descriptor.key;

    // Record initial position in tabMemory by closing or syncing groups
    await Promise.resolve();
    const observedDescriptors: unknown[] = [];
    const stopWatch = vue.watch(
      () => [...tabs.tabs.values()].map((item) => item.descriptor),
      (descriptors) => {
        observedDescriptors.push(descriptors);
      },
      { flush: "sync" },
    );

    const nextDescriptor = chatTab.ChatTabDescriptor.create({ sessionId: newSessionId });
    tabs.updateDescriptor(tab.tabId, nextDescriptor);

    expect(tab.descriptor).toBe(nextDescriptor);
    expect(observedDescriptors).toHaveLength(1);
    expect(observedDescriptors[0]).toEqual([nextDescriptor]);

    const panel = dock.getPanel(tab.tabId) as unknown as {
      api: { updateParameters: ReturnType<typeof vi.fn> };
      params: { tabId: string; input: unknown };
    };
    expect(panel.api.updateParameters).toHaveBeenCalledTimes(1);
    expect(panel.api.updateParameters).toHaveBeenCalledWith({
      tabId: tab.tabId,
      input: variants.ExtensibleVariants.serialize(nextDescriptor),
    });

    // Verify tabMemory migrated from oldKey -> nextDescriptor.key
    const storageSvc = root.get(storage.UiStorageService);
    const tabMemory = storageSvc.use("core:ui-workbench:tab-positions", {
      positions: (await import("zod")).z
        .record((await import("zod")).z.string(), (await import("zod")).z.object({ groupId: (await import("zod")).z.string(), index: (await import("zod")).z.number() }))
        .default({}),
    });
    expect(tabMemory.positions[oldKey]).toBeUndefined();
    expect(tabMemory.positions[nextDescriptor.key]).toEqual({ groupId: "group-1", index: 0 });

    stopWatch();
    uiScope.stop();
    root.dispose();
  });

  it("disposes unmounted tabs and syncs pinned state after dock.fromJSON", async () => {
    const root = di.Scope.createRoot();
    root.provideAll([storage.UiStorageService, tabsMod.UiTabsService]);
    await root.ready();

    const tabs = root.get(tabsMod.UiTabsService);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({
        descriptor: chatTab.ChatTabDescriptor,
        component: {} as never,
      });
    });

    const dock = createMockDock();
    dock.fromJSON.mockImplementation((layout: SerializedDockview) => {
      // Only mount tab-1 (pinned), intentionally skipping orphan tab-2.
      const panel1 = layout.panels["tab-1"];
      if (panel1) {
        dock.addPanel({ id: panel1.id, title: panel1.title, params: panel1.params, pinned: true } as any);
      }
    });
    tabs.attach(dock);

    const savedLayout = {
      grid: { root: { type: "branch", data: [] }, width: 800, height: 600, orientation: "HORIZONTAL" },
      panels: {
        "tab-1": {
          id: "tab-1",
          contentComponent: "extension",
          title: "Mounted Tab",
          params: {
            tabId: "tab-1",
            input: variants.ExtensibleVariants.serialize(
              chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("s-1") }),
            ),
          },
        },
        "tab-2": {
          id: "tab-2",
          contentComponent: "extension",
          title: "Orphan Tab",
          params: {
            tabId: "tab-2",
            input: variants.ExtensibleVariants.serialize(
              chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("s-2") }),
            ),
          },
        },
      },
    } as unknown as SerializedDockview;

    expect(tabs.restoreFromLayout(savedLayout, new Set(["primary"]))).toBe(true);
    expect(tabs.tabs.size).toBe(1);
    expect(tabs.get("tab-1")?.pinned).toBe(true);
    expect(tabs.get("tab-2")).toBeUndefined();

    uiScope.stop();
    root.dispose();
  });

  it("rolls back created tabs and tabCounter when dock.fromJSON throws", async () => {
    const root = di.Scope.createRoot();
    root.provideAll([storage.UiStorageService, tabsMod.UiTabsService]);
    await root.ready();

    const tabs = root.get(tabsMod.UiTabsService);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({
        descriptor: chatTab.ChatTabDescriptor,
        component: {} as never,
      });
    });

    const dock = createMockDock();
    dock.fromJSON.mockImplementation(() => {
      throw new Error("corrupt dockview grid");
    });
    tabs.attach(dock);

    const savedLayout = {
      grid: { root: { type: "branch", data: [] }, width: 800, height: 600, orientation: "HORIZONTAL" },
      panels: {
        "tab-9": {
          id: "tab-9",
          contentComponent: "extension",
          title: "Broken Tab",
          params: {
            tabId: "tab-9",
            input: variants.ExtensibleVariants.serialize(
              chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("s-9") }),
            ),
          },
        },
      },
    } as unknown as SerializedDockview;

    expect(() => tabs.restoreFromLayout(savedLayout, new Set(["primary"]))).toThrow("corrupt dockview grid");
    expect(tabs.tabs.size).toBe(0);

    const fresh = tabs.open(
      chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("s-fresh") }),
    );
    expect(fresh.tabId).toBe("tab-1");

    uiScope.stop();
    root.dispose();
  });
});
