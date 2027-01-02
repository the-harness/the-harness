import { resolve } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";
import type { ActivityBarContribution, ViewPanel } from "../../packages/ui-components-view/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");
type TabsModule = typeof import("../../packages/ui-tabs/src/index.ts");
type VariantsModule = typeof import("../../packages/variants/src/index.ts");
type PrimarySidebarModule = typeof import("../../packages/ui-primary-sidebar/src/index.ts");
type SecondarySidebarModule = typeof import("../../packages/ui-secondary-sidebar/src/index.ts");
type PanelModule = typeof import("../../packages/ui-panel/src/index.ts");
type VueModule = typeof import("../../apps/web/src/reactivity.ts");
type PrimarySidebar = InstanceType<PrimarySidebarModule["UiPrimarySidebarService"]>;
type SecondarySidebar = InstanceType<SecondarySidebarModule["UiSecondarySidebarService"]>;
type BottomPanel = InstanceType<PanelModule["UiPanelService"]>;
type TabsService = InstanceType<TabsModule["UiTabsService"]>;
type Dockview = Parameters<TabsService["attach"]>[0];

let harness: HarnessModules;
let di: DiModule;
let storage: StorageModule;
let tabs: TabsModule;
let variants: VariantsModule;
let primarySidebarModule: PrimarySidebarModule;
let secondarySidebarModule: SecondarySidebarModule;
let panelModule: PanelModule;
let vue: VueModule;
let root: InstanceType<DiModule["Scope"]>;
let owner: ReturnType<VueModule["effectScope"]>;
let primarySidebar: PrimarySidebar;
let secondarySidebar: SecondarySidebar;
let bottomPanel: BottomPanel;
let tabsService: TabsService;
let TestTab: {
  create(props: { name: string }): InstanceType<TabsModule["TabDescriptor"]>;
} & import("@harness/variants").VariantConstructor<InstanceType<TabsModule["TabDescriptor"]>>;

interface FakeGroup {
  id: string;
  panels: FakePanel[];
  activePanel: FakePanel | undefined;
}

interface FakePanel {
  id: string;
  group: FakeGroup;
  view: { content: { element: EventTarget } };
  api: {
    isPinned: boolean;
    setActive(): void;
    setTitle(title: string): void;
    close(): void;
    moveTo(target: { group: FakeGroup; index?: number }): void;
  };
}

function fakeDock(initial: string[] = [], width = 1440) {
  const panels: FakePanel[] = [];
  const added: Record<string, unknown>[] = [];
  const closed: string[] = [];
  const activated: string[] = [];
  const byId = new Map<string, FakePanel>();
  const group: FakeGroup = { id: "editors", panels: [], activePanel: undefined };
  const add = (id: string): FakePanel => {
    const panel: FakePanel = {
      id,
      group,
      view: { content: { element: new EventTarget() } },
      api: {
        isPinned: false,
        setActive: () => activated.push(id),
        setTitle: () => {},
        close: () => closed.push(id),
        moveTo: () => {},
      },
    };
    panels.push(panel);
    group.panels.push(panel);
    byId.set(id, panel);
    return panel;
  };
  for (const id of initial) add(id);
  const listen = () => ({ dispose() {} });
  const dock = {
    width,
    groups: [group],
    activeGroup: group,
    panels,
    getPanel: (id: string) => byId.get(id),
    getGroup: (id: string) => (id === group.id ? group : undefined),
    addPanel: (options: Record<string, unknown>) => {
      added.push(options);
      return add(String(options.id));
    },
    onDidLayoutChange: listen,
    onDidActivePanelChange: listen,
    onDidActiveGroupChange: listen,
    onDidAddPanel: listen,
    onDidAddGroup: listen,
    onDidRemoveGroup: listen,
    onDidPanelPinnedChange: listen,
    onWillDragPanel: listen,
    onWillShowOverlay: listen,
    onWillDrop: listen,
    onDidMovePanel: listen,
    onDidRemovePanel: listen,
  };
  return { dock: dock as unknown as Dockview, added, closed, activated };
}

function registerPrimaryPanels(panels: readonly ViewPanel[]): () => void {
  const registration = owner.run(() => vue.effectScope())!;
  registration.run(() => {
    for (const panel of panels) primarySidebar.usePanel(panel);
  });
  return () => registration.stop();
}

function registerSecondaryPanels(panels: readonly ViewPanel[]): () => void {
  const registration = owner.run(() => vue.effectScope())!;
  registration.run(() => {
    for (const panel of panels) secondarySidebar.usePanel(panel);
  });
  return () => registration.stop();
}

function registerBottomPanels(panels: readonly ViewPanel[]): () => void {
  const registration = owner.run(() => vue.effectScope())!;
  registration.run(() => {
    for (const panel of panels) bottomPanel.usePanel(panel);
  });
  return () => registration.stop();
}

beforeAll(async () => {
  // Sidebar/panel services use vue; DI scopes must share its reactivity, as in apps/web.
  harness = await createHarnessModules({
    aliases: [{ find: /^reactivity$/, replacement: resolve(process.cwd(), "apps/web/src/reactivity.ts") }],
  });
  [di, storage, tabs, variants, primarySidebarModule, secondarySidebarModule, panelModule, vue] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<TabsModule>("/packages/ui-tabs/src/index.ts"),
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
    harness.load<PrimarySidebarModule>("/packages/ui-primary-sidebar/src/index.ts"),
    harness.load<SecondarySidebarModule>("/packages/ui-secondary-sidebar/src/index.ts"),
    harness.load<PanelModule>("/packages/ui-panel/src/index.ts"),
    harness.load<VueModule>("reactivity"),
  ]);

  class RegistryTestTab extends tabs.TabDescriptor.withFields({
    name: z.string(),
  }) {
    get key(): string {
      return `test:${this.name}`;
    }
    get defaultTitle(): string {
      return this.name;
    }
  }
  variants.variant("test:registry:tab")(RegistryTestTab);
  TestTab = RegistryTestTab;
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  root = di.Scope.createRoot();
  owner = vue.effectScope();
  owner.run(() => {
    root.provideAll([
      storage.UiStorageService,
      tabs.UiTabsService,
      primarySidebarModule.UiPrimarySidebarService,
      secondarySidebarModule.UiSecondarySidebarService,
      panelModule.UiPanelService,
    ]);
  });
  primarySidebar = root.get(primarySidebarModule.UiPrimarySidebarService);
  secondarySidebar = root.get(secondarySidebarModule.UiSecondarySidebarService);
  bottomPanel = root.get(panelModule.UiPanelService);
  tabsService = root.get(tabs.UiTabsService);
});

afterEach(() => {
  vi.unstubAllGlobals();
  owner.stop();
  root.dispose();
});

describe("workbench extension registry", () => {
  it("registers extensions and flattens their panel contributions", () => {
    const first = registerPrimaryPanels([
      {
        id: "chat",
        title: "Chat",
        icon: "chat",
        component: {} as never,
      },
    ]);

    expect(primarySidebar.panels().map((panel) => panel.id)).toEqual(["chat"]);

    first();
    expect(primarySidebar.panels()).toEqual([]);
  });

  it("ignores open calls before attach and for unknown panels", () => {
    registerPrimaryPanels([]);
    expect(() => primarySidebar.open("missing")).not.toThrow();

    const { dock, added } = fakeDock(["primary"]);
    owner.run(() => tabsService.attach(dock));
    primarySidebar.open("missing");
    expect(added).toEqual([]);
  });

  it("activates an existing panel instead of adding a duplicate", () => {
    owner.run(() =>
      tabsService.useRenderer({
        descriptor: TestTab,
        component: {} as never,
      }),
    );
    const { dock, added, activated } = fakeDock([]);
    owner.run(() => tabsService.attach(dock));

    const tab = tabsService.openPrimary("primary", TestTab.create({ name: "Main" }));
    added.length = 0;
    activated.length = 0;

    tabsService.openPrimary("primary", TestTab.create({ name: "Main 2" }));

    expect(added).toEqual([]);
    expect(activated).toEqual([tab.tabId]);
  });

  it("opens editor panels next to the chat and groups matching right-hand views", () => {
    registerSecondaryPanels([
      {
        id: "explorer",
        title: "Explorer",
        icon: "files",
        component: {} as never,
      },
      {
        id: "context",
        title: "Context",
        icon: "context",
        component: {} as never,
      },
    ]);
    registerPrimaryPanels([
      {
        id: "sessions",
        title: "Conversations",
        icon: "sessions",
        component: {} as never,
      },
    ]);
    owner.run(() =>
      tabsService.useRenderer({
        descriptor: TestTab,
        component: {} as never,
      }),
    );
    const { dock, added } = fakeDock(["primary"]);
    owner.run(() => tabsService.attach(dock));

    secondarySidebar.open("explorer");
    expect({
      views: secondarySidebar.views.value,
      active: secondarySidebar.active.value,
      visible: secondarySidebar.visible.value,
    }).toMatchObject({ views: ["explorer"], active: "explorer", visible: true });

    secondarySidebar.open("context");
    expect({
      views: secondarySidebar.views.value,
      active: secondarySidebar.active.value,
    }).toMatchObject({ views: ["context", "explorer"], active: "context" });

    tabsService.open(TestTab.create({ name: "notes" }));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      title: "notes",
      position: { referenceGroup: "editors", direction: "within" },
    });

    primarySidebar.open("sessions");
    expect({
      active: primarySidebar.active.value,
      visible: primarySidebar.visible.value,
    }).toMatchObject({ active: "sessions", visible: true });
  });

  it("mounts new editor panels inside the active editor on a narrow viewport", () => {
    owner.run(() =>
      tabsService.useRenderer({
        descriptor: TestTab,
        component: {} as never,
      }),
    );
    const { dock, added } = fakeDock(["primary"], 600);
    owner.run(() => tabsService.attach(dock));

    tabsService.open(TestTab.create({ name: "preview" }));

    expect(added[0]).toMatchObject({
      position: { referenceGroup: "editors", direction: "within" },
    });
  });

  it("closes contributed panels when an extension is unregistered", () => {
    const registration = registerBottomPanels([
      {
        id: "notes",
        title: "Notes",
        icon: "notes",
        component: {} as never,
      },
    ]);
    bottomPanel.open("notes");
    expect(bottomPanel.views.value).toEqual(["notes"]);

    registration();
    expect(bottomPanel.views.value).toEqual([]);
    expect(bottomPanel.panels().some((entry) => entry.id === "notes")).toBe(false);

    const { dock, closed } = fakeDock();
    owner.run(() => {
      tabsService.useRenderer({ descriptor: TestTab, component: {} as never });
      tabsService.attach(dock);
    });
    const tab = tabsService.open(TestTab.create({ name: "notes" }));
    tabsService.close(tab.tabId);
    expect(closed).toEqual([tab.tabId]);
  });

  it("keeps a replacement registered under the same id when the old registration is disposed", () => {
    const panel = (title: string): ViewPanel => ({
      id: "workspace-panel",
      title,
      icon: title,
      component: {} as never,
    });
    const original = registerSecondaryPanels([panel("original")]);
    registerSecondaryPanels([panel("replacement")]);

    original();

    expect(secondarySidebar.panels().map((entry) => ({ id: entry.id, title: entry.title }))).toEqual([
      { id: "workspace-panel", title: "replacement" },
    ]);
  });

  it("preserves primary sidebar active stack across disposal, hiding, and fallback", () => {
    registerPrimaryPanels([
      {
        id: "sessions",
        title: "Conversations",
        icon: "sessions",
        component: {} as never,
      },
    ]);
    const disposeExtensions = registerPrimaryPanels([
      {
        id: "extensions",
        title: "Extensions",
        icon: "extensions",
        component: {} as never,
      },
    ]);
    primarySidebar.open("sessions");
    primarySidebar.open("extensions");
    expect(primarySidebar.active.value).toBe("extensions");
    expect(primarySidebar.visible.value).toBe(true);

    disposeExtensions();
    expect(primarySidebar.active.value).toBe("sessions");
    expect(primarySidebar.visible.value).toBe(true);

    registerPrimaryPanels([
      {
        id: "extensions",
        title: "Extensions",
        icon: "extensions",
        component: {} as never,
      },
    ]);
    expect(primarySidebar.active.value).toBe("extensions");
    expect(primarySidebar.visible.value).toBe(true);

    primarySidebar.hide();
    expect(primarySidebar.visible.value).toBe(false);
    expect(primarySidebar.active.value).toBe("extensions");

    primarySidebar.show();
    expect(primarySidebar.visible.value).toBe(true);
    expect(primarySidebar.active.value).toBe("extensions");
  });
});
