import { brand } from "@harness/brand";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { resolve } from "node:path";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type Di = typeof import("../../packages/di/src/index.ts");
type Ui = typeof import("../../packages/ui-workspace/src/index.ts");
type Rpc = typeof import("../../packages/rpc/src/index.ts");
type Stream = typeof import("../../packages/stream/src/index.ts");
type StateSync = typeof import("../../packages/state-sync/src/index.ts");
type Storage = typeof import("../../packages/ui-storage/src/index.ts");
type Sessions = typeof import("../../packages/session-manager/src/ui/index.ts");
type Gateway = typeof import("../../packages/gateway/src/ui/index.ts");
let harness: HarnessModules;
let vue: typeof import("vue");
let di: Di, ui: Ui, rpc: Rpc, stream: Stream, stateSync: StateSync, storage: Storage, sessions: Sessions, gateway: Gateway;
beforeAll(async () => {
  harness = await createHarnessModules({ aliases: [
    { find: /^vue$/, replacement: resolve("node_modules/vue/dist/vue.runtime.esm-bundler.js") },
    { find: "@harness/gateway/ui", replacement: resolve("packages/gateway/src/ui/index.ts") },
    { find: "@harness/workspace-fs/rpc", replacement: resolve("packages/workspace-fs/src/rpc.ts") },
    { find: "@harness/workspace-fs/contract", replacement: resolve("packages/workspace-fs/src/contract.ts") },
    { find: "@harness/workspace-fs/node-id", replacement: resolve("packages/workspace-fs/src/node-id.ts") },
    { find: "@harness/workspace-fs/ui", replacement: resolve("packages/workspace-fs/src/root.ts") },
  ] });
  [di, ui, rpc, stream, stateSync, storage, sessions, gateway, vue] = await Promise.all([
    harness.load<Di>("/packages/di/src/index.ts"),
    harness.load<Ui>("/packages/ui-workspace/src/index.ts"),
    harness.load<Rpc>("/packages/rpc/src/index.ts"),
    harness.load<Stream>("/packages/stream/src/index.ts"),
    harness.load<StateSync>("/packages/state-sync/src/index.ts"),
    harness.load<Storage>("/packages/ui-storage/src/index.ts"),
    harness.load<Sessions>("/packages/session-manager/src/ui/index.ts"),
    harness.load<Gateway>("/packages/gateway/src/ui/index.ts"),
    harness.load<typeof import("vue")>(resolve("node_modules/vue/dist/vue.runtime.esm-bundler.js")),
  ]);
});
afterAll(async () => { await harness.close(); });

it("releases root children and remote effects when replacing the workspace service", async () => {
  const { ref, reactive, nextTick } = vue;
  const scope = di.createRootScope();
  const remoteScope = scope.createChild();
  const workspaces = reactive({ items: { items: [{ id: "default", name: "Local", folders: ["/local"], instructions: "" }], synced: true } });
  const harnesses = ref([{ harnessId: "remote", name: "Remote", status: "connected" }]);
  const activeWatches = new Map<string, number>();
  class TestStorage {
    scope() { return this; }
    use() { return reactive({ activeWorkspaceId: "default", lastPickerParent: "" }); }
  }
  class TestSessions { current = ref(undefined); }
  class TestSync { use() { return workspaces; } }
  class TestGateway {
    harnesses = harnesses;
    defaultHarnessId = ref("local");
    scope() { return remoteScope; }
  }
  class TestRpc {
    use() {
      return {
        browseRoot: async () => ({ root: "/" }),
        readDir: async () => ({ entries: [], truncated: false }),
      };
    }
  }
  class TestStream {
    use() {
      return {
        async *watchRoots({ roots }: { roots: string[] }, signal: AbortSignal) {
          const root = roots[0]!;
          activeWatches.set(root, (activeWatches.get(root) ?? 0) + 1);
          try {
            await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
            if (false) yield {};
          } finally { activeWatches.set(root, activeWatches.get(root)! - 1); }
        },
      };
    }
  }
  function stub<C extends new (...args: any[]) => any>(base: C, value: unknown): C {
    return class extends base {
      constructor(..._args: any[]) { return value as InstanceType<C>; }
    } as C;
  }
  scope.provideAll([
    [storage.UiStorageService, stub(storage.UiStorageService, new TestStorage())],
    [sessions.UiSessionManagerService, stub(sessions.UiSessionManagerService, new TestSessions())],
    [stateSync.StateSyncClientService, stub(stateSync.StateSyncClientService, new TestSync())],
    [gateway.UiGatewayService, stub(gateway.UiGatewayService, new TestGateway())],
    [rpc.RpcClientService, stub(rpc.RpcClientService, new TestRpc())],
    [stream.StreamClientService, stub(stream.StreamClientService, new TestStream())],
    ui.UiWorkspaceManagerService,
  ]);
  try {
    const old = scope.get(ui.UiWorkspaceManagerService);
    await scope.ready();
    const oldRoot = old.getRoot("/local");
    const remoteRoot = old.getRoot("/remote");
    const workspaceChild = old.scope(brand<WorkspaceId>("default"));
    const remoteEffect = (old as unknown as { remoteSyncs: Map<string, { effect: { active: boolean } }> }).remoteSyncs.get("remote")!.effect;
    await scope.ready();
    expect(activeWatches.get("/local")).toBe(1);
    expect(activeWatches.get("/remote")).toBe(1);
    expect(remoteEffect.active).toBe(true);

    scope.unprovide(ui.UiWorkspaceManagerService);
    scope.provide(ui.UiWorkspaceManagerService);
    const replacement = scope.get(ui.UiWorkspaceManagerService);
    await scope.ready();
    await expect.poll(() => activeWatches.get("/local")).toBe(1);
    await expect.poll(() => activeWatches.get("/remote")).toBe(0);
    expect(remoteEffect.active).toBe(false);
    expect(workspaceChild.isDisposed).toBe(true);
    await expect(oldRoot.loadDir()).rejects.toThrow();
    await expect(remoteRoot.loadDir()).rejects.toThrow();
    expect(() => old.getRoot("/new")).toThrow("disposed");

    workspaces.items.items[0]!.folders = ["/next"];
    harnesses.value = [{ harnessId: "next-remote", name: "Next", status: "connected" }];
    await nextTick();
    await scope.ready();
    expect(replacement.activeRoots.value).toEqual(["/next"]);
    expect((old as unknown as { remoteSyncs: Map<string, unknown> }).remoteSyncs.size).toBe(0);
    expect(replacement.getRoot("/next")).toBeDefined();
    await scope.ready();
    await expect.poll(() => activeWatches.get("/next")).toBe(1);
  } finally { scope.dispose(); }
});
