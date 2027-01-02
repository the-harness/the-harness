import { resolve } from "node:path";
import { brand } from "@harness/brand";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");
type TabsModule = typeof import("../../packages/ui-tabs/src/index.ts");
type ReactivityModule = typeof import("../../apps/web/src/reactivity.ts");
type ChatTabModule = typeof import("../../packages/ui-chat-workbench/src/tabs/ChatTab.ts");

let harness: HarnessModules;
let di: DiModule;
let storage: StorageModule;
let tabs: TabsModule;
let vue: ReactivityModule;
let chatTab: ChatTabModule;

const reactivityEntry = resolve(process.cwd(), "apps/web/src/reactivity.ts");

beforeAll(async () => {
  // UiTabsService uses vue; the DI scopes must share its reactivity, as in apps/web.
  harness = await createHarnessModules({
    aliases: [
      { find: /^reactivity$/, replacement: reactivityEntry },
    ],
  });
  [di, storage, tabs, vue, chatTab] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<TabsModule>("/packages/ui-tabs/src/index.ts"),
    harness.load<ReactivityModule>("reactivity"),
    harness.load<ChatTabModule>("/packages/ui-chat-workbench/src/tabs/ChatTab.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

function setup() {
  class TestTab extends tabs.TabDescriptor.withFields({
    id: z.string(),
  }) {
    get key(): string {
      return `test:${this.id}`;
    }
    get defaultTitle(): string {
      return this.id;
    }
  }
  const root = di.Scope.createRoot({ id: "root" });
  root.provideAll([storage.UiStorageService, tabs.UiTabsService]);
  return { root, service: root.get(tabs.UiTabsService), TestTab };
}

describe("UiTabsService.runOnce", () => {
  it("runs once per tab and key, in the tab's scope", () => {
    const { root, service, TestTab } = setup();
    const a = service.open(TestTab.create({ id: "a" }));
    const b = service.open(TestTab.create({ id: "b" }));
    const calls: string[] = [];
    const record = (label: string) => () => {
      calls.push(`${label}:${di.inject(tabs.TabContext).descriptor.key}`);
    };

    service.runOnce(a, "bind", record("bind"));
    service.runOnce(a, "bind", record("bind"));
    service.runOnce(a, "other", record("other"));
    service.runOnce(b, "bind", record("bind"));
    service.runOnce(b, "bind", record("bind"));

    expect(calls).toEqual(["bind:test:a", "other:test:a", "bind:test:b"]);
    root.dispose();
  });

  it("disposes effects created in the callback with the tab", () => {
    const { root, service, TestTab } = setup();
    const source = vue.ref(0);
    let effectRuns = 0;
    let disposed = false;
    const tab = service.open(TestTab.create({ id: "a" }));
    service.runOnce(tab, "bind", () => {
      vue.watchSyncEffect(() => {
        void source.value;
        effectRuns++;
      });
      vue.onScopeDispose(() => {
        disposed = true;
      });
    });
    source.value++;
    expect(effectRuns).toBe(2);

    service.close(tab.tabId);
    expect(disposed).toBe(true);
    expect(tab.scope.isDisposed).toBe(true);
    source.value++;
    expect(effectRuns).toBe(2);
    root.dispose();
  });

  it("retries a key whose callback threw and stops the failed attempt's effects", () => {
    const { root, service, TestTab } = setup();
    const tab = service.open(TestTab.create({ id: "a" }));
    const source = vue.ref(0);
    let effectRuns = 0;
    expect(() =>
      service.runOnce(tab, "bind", () => {
        vue.watchSyncEffect(() => {
          void source.value;
          effectRuns++;
        });
        throw new Error("bind failed");
      }),
    ).toThrow("bind failed");
    source.value++;
    expect(effectRuns).toBe(1);

    let runs = 0;
    service.runOnce(tab, "bind", () => void runs++);
    service.runOnce(tab, "bind", () => void runs++);
    expect(runs).toBe(1);
    root.dispose();
  });
});

describe("tab open helpers", () => {
  it("bind a chat tab that was created by a plain open", () => {
    const { root, service } = setup();
    const sessionId = brand<SessionId>("s1");
    const title = vue.shallowRef("Renamed chat");
    const titles = { title: (id: SessionId) => (id === sessionId ? title.value : "New conversation") };
    const plain = service.open(chatTab.ChatTabDescriptor.create({ sessionId }));
    expect(plain.title).toBe("Chat");

    const open = () =>
      chatTab.openChatTab(service, titles as never, { id: sessionId });
    open();
    open();
    expect(service.tabs.size).toBe(1);
    expect(plain.title).toBe("Renamed chat");
    root.dispose();
  });
});

describe("UiTabsService reactive visibility (when)", () => {
  function createMockDock() {
    const panels = new Map<string, {
      id: string;
      group: { id: string; panels: any[] };
      api: {
        isActive: boolean;
        isPinned: boolean;
        setActive: () => void;
        setTitle: () => void;
        close: () => void;
        updateParameters: () => void;
      };
      focus: () => void;
    }>();
    const removeListeners = new Set<(panel: any) => void>();
    const defaultGroup = { id: "g1", panels: [] as any[], activePanel: undefined as any };
    const api = {
      panels: [] as any[],
      groups: [defaultGroup],
      activePanel: undefined as any,
      getPanel(id: string) {
        return panels.get(id);
      },
      getGroup(id: string) {
        return id === defaultGroup.id ? defaultGroup : undefined;
      },
      addPanel(opts: { id: string }) {
        const panel = {
          id: opts.id,
          group: defaultGroup,
          api: {
            isActive: true,
            isPinned: false,
            setActive() {},
            setTitle() {},
            close() {
              panels.delete(opts.id);
              defaultGroup.panels = defaultGroup.panels.filter((p) => p.id !== opts.id);
              api.panels = [...panels.values()];
              for (const fn of removeListeners) fn(panel);
            },
            updateParameters() {},
          },
          focus() {},
        };
        panels.set(opts.id, panel);
        defaultGroup.panels.push(panel);
        api.panels = [...panels.values()];
        return panel;
      },
      clear() {},
      onDidLayoutChange() { return { dispose() {} }; },
      onDidActivePanelChange() { return { dispose() {} }; },
      onDidActiveGroupChange() { return { dispose() {} }; },
      onDidAddPanel() { return { dispose() {} }; },
      onDidAddGroup() { return { dispose() {} }; },
      onDidRemoveGroup() { return { dispose() {} }; },
      onDidPanelPinnedChange() { return { dispose() {} }; },
      onWillDragPanel() { return { dispose() {} }; },
      onWillShowOverlay() { return { dispose() {} }; },
      onWillDrop() { return { dispose() {} }; },
      onDidMovePanel() { return { dispose() {} }; },
      onDidRemovePanel(fn: (panel: any) => void) {
        removeListeners.add(fn);
        return { dispose() { removeListeners.delete(fn); } };
      },
    };
    return { api, panels };
  }

  it("hides and re-mounts a tab when reactive `when` toggles without disposing its scope", async () => {
    const { root, service } = setup();
    const { api, panels } = createMockDock();
    const detach = service.attach(api as never);

    const active = vue.shallowRef("s1");
    const tab = service.open(chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("b1") }), {
      when: () => active.value === "s1",
    });

    expect(tab.visible).toBe(true);
    expect(panels.has(tab.tabId)).toBe(true);
    expect(tab.scope.isDisposed).toBe(false);

    // Switching away hides the panel without disposing the tab or its scope.
    active.value = "s2";
    await vue.nextTick();
    expect(tab.visible).toBe(false);
    expect(panels.has(tab.tabId)).toBe(false);
    expect(service.tabs.has(tab.tabId)).toBe(true);
    expect(tab.scope.isDisposed).toBe(false);

    // Opening the same descriptor while hidden reuses the existing tab instead of duplicating.
    const reused = service.open(chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("b1") }), {
      when: () => active.value === "s1",
    });
    expect(reused).toBe(tab);
    expect(panels.has(tab.tabId)).toBe(false);

    // Switching back re-mounts the panel.
    active.value = "s1";
    await vue.nextTick();
    expect(tab.visible).toBe(true);
    expect(panels.has(tab.tabId)).toBe(true);

    // Explicit close disposes the tab.
    service.close(tab.tabId);
    expect(service.tabs.has(tab.tabId)).toBe(false);
    expect(tab.scope.isDisposed).toBe(true);

    detach();
    root.dispose();
  });

  it("applies hooks.when when explicit options.when is omitted", async () => {
    const { root, service } = setup();
    const { api, panels } = createMockDock();
    const detach = service.attach(api as never);

    const activeWorkspace = vue.shallowRef("ws-a");
    root.setup(() => {
      service.hooks.when.use(() => {
        const owner = activeWorkspace.value;
        return () => activeWorkspace.value === owner;
      });
    });

    const tabA = service.open(chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("a") }));
    const explicit = vue.shallowRef(true);
    const tabExplicit = service.open(chatTab.ChatTabDescriptor.create({ sessionId: brand<SessionId>("explicit") }), {
      when: () => explicit.value,
    });

    expect(panels.has(tabA.tabId)).toBe(true);
    expect(panels.has(tabExplicit.tabId)).toBe(true);

    activeWorkspace.value = "ws-b";
    await vue.nextTick();
    expect(tabA.visible).toBe(false);
    expect(panels.has(tabA.tabId)).toBe(false);
    expect(tabExplicit.visible).toBe(true);
    expect(panels.has(tabExplicit.tabId)).toBe(true);

    activeWorkspace.value = "ws-a";
    await vue.nextTick();
    expect(tabA.visible).toBe(true);
    expect(panels.has(tabA.tabId)).toBe(true);

    detach();
    root.dispose();
  });
});
