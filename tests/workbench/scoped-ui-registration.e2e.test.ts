import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

let harness: Awaited<ReturnType<typeof createHarnessModules>>;
let di: typeof import("../../packages/di/src/index.ts");
let storage: typeof import("../../packages/ui-storage/src/index.ts");
let tabs: typeof import("../../packages/ui-tabs/src/index.ts");
let workbenchModule: typeof import("../../packages/ui-workbench/src/workbench.ts");
let vue: typeof import("../../apps/web/src/reactivity.ts");
let root: ReturnType<typeof di.createRootScope>;
let owner: ReturnType<typeof vue.effectScope>;
let workbench: InstanceType<typeof workbenchModule.UiWorkbenchService>;
beforeAll(async () => {
  harness = await createHarnessModules();
  [di, storage, tabs, workbenchModule, vue] = await Promise.all([
    harness.load<typeof di>("/packages/di/src/index.ts"),
    harness.load<typeof storage>("/packages/ui-storage/src/index.ts"),
    harness.load<typeof tabs>("/packages/ui-tabs/src/index.ts"),
    harness.load<typeof workbenchModule>("/packages/ui-workbench/src/workbench.ts"),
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
  workbench = owner.run(() => {
    root.provideAll([
      storage.UiStorageService,
      tabs.UiTabsService,
      workbenchModule.UiWorkbenchService,
    ]);
    return root.get(workbenchModule.UiWorkbenchService);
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
  const extension = { id: "shared", panels: [] };
  try {
    first.run(() => workbench.use(extension));
    second.run(() => workbench.use(extension));
    first.stop();
    expect(workbench.extensions.get("shared")).toBe(extension);
    second.stop();
    expect(workbench.extensions.has("shared")).toBe(false);
  } finally {
    first.stop();
    second.stop();
  }
});

it("revokes an extension disposed synchronously during publication", () => {
  const contributor = vue.effectScope(true);
  const stop = vue.watch(() => workbench.extensions.size, () => contributor.stop(), { flush: "sync" });
  try {
    contributor.run(() => workbench.use({ id: "retired" }));
    expect(workbench.extensions.has("retired")).toBe(false);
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
