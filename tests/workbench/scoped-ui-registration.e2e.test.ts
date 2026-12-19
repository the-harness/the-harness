import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

let harness: Awaited<ReturnType<typeof createHarnessModules>>;
let di: typeof import("../../packages/di/src/index.ts");
let storage: typeof import("../../packages/ui-storage/src/index.ts");
let tabs: typeof import("../../packages/ui-tabs/src/index.ts");
let primarySidebarModule: typeof import("../../packages/ui-primary-sidebar/src/index.ts");
let secondarySidebarModule: typeof import("../../packages/ui-secondary-sidebar/src/index.ts");
let panelModule: typeof import("../../packages/ui-panel/src/index.ts");
let vue: typeof import("../../apps/web/src/reactivity.ts");
let root: ReturnType<typeof di.createRootScope>;
let owner: ReturnType<typeof vue.effectScope>;
let secondarySidebar: InstanceType<typeof secondarySidebarModule.UiSecondarySidebarService>;
beforeAll(async () => {
  harness = await createHarnessModules();
  [di, storage, tabs, primarySidebarModule, secondarySidebarModule, panelModule, vue] = await Promise.all([
    harness.load<typeof di>("/packages/di/src/index.ts"),
    harness.load<typeof storage>("/packages/ui-storage/src/index.ts"),
    harness.load<typeof tabs>("/packages/ui-tabs/src/index.ts"),
    harness.load<typeof primarySidebarModule>("/packages/ui-primary-sidebar/src/index.ts"),
    harness.load<typeof secondarySidebarModule>("/packages/ui-secondary-sidebar/src/index.ts"),
    harness.load<typeof panelModule>("/packages/ui-panel/src/index.ts"),
    harness.load<typeof vue>("/apps/web/src/reactivity.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

beforeEach(async () => {
  root = di.createRootScope();
  // The SSR test graph resolves DI reactivity and Vue separately.
  owner = vue.effectScope();
  secondarySidebar = owner.run(() => {
    root.provideAll([
      storage.UiStorageService,
      tabs.UiTabsService,
      primarySidebarModule.UiPrimarySidebarService,
      secondarySidebarModule.UiSecondarySidebarService,
      panelModule.UiPanelService,
    ]);
    return root.get(secondarySidebarModule.UiSecondarySidebarService);
  })!;
  await root.ready();
});

afterEach(() => {
  owner.stop();
  root.dispose();
});

it("retains a repeated extension object until its current owner stops", () => {
  const first = vue.effectScope(true);
  const second = vue.effectScope(true);
  const panel = {
    id: "shared",
    title: "Shared",
    icon: "i-codicon-eye",
    component: {} as never,
  };
  try {
    first.run(() => secondarySidebar.usePanel(panel));
    second.run(() => secondarySidebar.usePanel(panel));
    first.stop();
    expect(secondarySidebar.panels().find((entry) => entry.id === "shared")).toBe(panel);
    second.stop();
    expect(secondarySidebar.panels().some((entry) => entry.id === "shared")).toBe(false);
  } finally {
    first.stop();
    second.stop();
  }
});

it("revokes an extension disposed synchronously during publication", () => {
  const contributor = vue.effectScope(true);
  const stop = vue.watch(() => secondarySidebar.panels().length, () => contributor.stop(), { flush: "sync" });
  try {
    contributor.run(() =>
      secondarySidebar.usePanel({
        id: "retired",
        title: "Retired",
        icon: "i-codicon-eye",
        component: {} as never,
      }),
    );
    expect(secondarySidebar.panels().some((entry) => entry.id === "retired")).toBe(false);
  } finally {
    stop();
    contributor.stop();
  }
});

it.each(["object", "callback"])("owns each registration of the same status presenter %s", async (kind) => {
  const status = await harness.load<typeof import("../../packages/session-status/src/ui.ts")>(
    "/packages/session-status/src/ui.ts",
  );
  const sync = await harness.load<typeof import("../../packages/state-sync/src/index.ts")>(
    "/packages/state-sync/src/index.ts",
  );
  const transport = await harness.load<typeof import("../../packages/transport/src/index.ts")>(
    "/packages/transport/src/index.ts",
  );
  const reactive = await harness.load<typeof import("reactivity")>("reactivity");
  class InertTransport extends transport.TransportClient {
    async call() {}
    async *stream() {}
  }
  root.provideAll([
    [transport.TransportClient, InertTransport],
    sync.StateSyncClientService,
    status.UiSessionStatusService,
  ]);
  const service = root.get(status.UiSessionStatusService);
  await root.ready();
  const value = status.RunningSessionStatus.create({});
  const view = { icon: "custom" };
  const presenter = kind === "object" ? view : () => view;
  const first = reactive.effectScope(true);
  const second = reactive.effectScope(true);
  try {
    first.run(() => service.usePresenter(status.RunningSessionStatus, presenter));
    second.run(() => service.usePresenter(status.RunningSessionStatus, presenter));
    first.stop();
    expect(service.present(value)).toBe(view);
    second.stop();
    expect(service.present(value).icon).not.toBe("custom");
    const third = reactive.effectScope(true);
    const stop = reactive.watch(() => service.present(value), () => third.stop(), { flush: "sync" });
    third.run(() => service.usePresenter(status.RunningSessionStatus, presenter));
    expect(service.present(value).icon).not.toBe("custom");
    stop();
    third.stop();
  } finally {
    first.stop();
    second.stop();
  }
});
