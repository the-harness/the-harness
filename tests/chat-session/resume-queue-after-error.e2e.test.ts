import { computed, shallowRef } from "vue";
import { describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

describe("useComposerQueueDelivery resume queue after error", () => {
  it("calls chatControl.resume() when resuming an idle pending queue, and steerQueued(0) otherwise", async () => {
    const modules = await createHarnessModules();
    try {
      const [
        brandMod,
        chatComposerUi,
        chatControlUi,
        chatQueueUi,
        di,
        llmMod,
        rpcMod,
        stateSyncMod,
        transportMod,
        uiSessionsMod,
        uiStorageMod,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/brand/src/index.ts")>(
          "/packages/brand/src/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-composer/src/ui/index.ts")>(
          "/packages/chat-composer/src/ui/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-control/src/ui.ts")>(
          "/packages/chat-control/src/ui.ts",
        ),
        modules.load<typeof import("../../packages/chat-queue/src/ui/index.ts")>(
          "/packages/chat-queue/src/ui/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>(
          "/packages/llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/rpc/src/index.ts")>(
          "/packages/rpc/src/index.ts",
        ),
        modules.load<typeof import("../../packages/state-sync/src/index.ts")>(
          "/packages/state-sync/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-manager/src/ui/index.ts")>(
          "/packages/session-manager/src/ui/index.ts",
        ),
        modules.load<typeof import("../../packages/ui-storage/src/index.ts")>(
          "/packages/ui-storage/src/index.ts",
        ),
      ]);

      const sessionId = brandMod.brand<
        import("../../packages/session-manager/src/types.ts").SessionId
      >("session-resume-test");

      const running = shallowRef(false);
      const pendingItems = shallowRef([
        llmMod.UserMessage.create({
          content: [llmMod.TextBlock.create({ text: "failed turn message" })],
        }),
      ]);
      const queueItems = shallowRef<
        InstanceType<(typeof llmMod)["UserMessage"]>[]
      >([]);

      const resumeSpy = vi.fn();
      const steerSpy = vi.fn();
      const steerQueuedSpy = vi.fn();

      class StubTransportClient extends transportMod.TransportClient {
        readonly optimisticWindowMs = shallowRef(500);
        override childScope() {
          return this as never;
        }
        override call(): never {
          throw new Error("unused");
        }
        override openStream(): never {
          throw new Error("unused");
        }
        override onDisconnect() {
          return () => {};
        }
      }

      class StubRpcClientService extends rpcMod.RpcClientService {
        override use() {
          return {
            get: async () => [],
            set: async () => {},
          } as never;
        }
      }

      class StubStateSyncClientService extends stateSyncMod.StateSyncClientService {
        override use() {
          return new Proxy(
            {
              active: shallowRef(false),
              notice: shallowRef(""),
            } as Record<string, unknown>,
            {
              get(target, prop: string) {
                if (prop in target) return target[prop];
                return {
                  items: [],
                  entries: new Map(),
                  value: undefined,
                  synced: shallowRef(true),
                };
              },
            },
          ) as never;
        }
      }

      class StubUiSessionManagerService extends uiSessionsMod.UiSessionManagerService {
        override readonly sessions = computed(() => [{ id: sessionId } as never]);
      }

      class StubUiChatControlService extends chatControlUi.UiChatControlService {
        override readonly isRunning = computed(() => running.value);
        override resume(): void {
          resumeSpy();
        }
        override steer(): void {
          steerSpy();
        }
      }

      class StubUiChatQueueService extends chatQueueUi.UiChatQueueService {
        override readonly pending = computed(() => pendingItems.value);
        override readonly queue = computed(() => queueItems.value);
        override steerQueued(index = 0): void {
          steerQueuedSpy(index);
        }
      }

      const root = di.Scope.createRoot();
      try {
        root.provideAll([
          [transportMod.TransportClient, StubTransportClient],
          [rpcMod.RpcClientService, StubRpcClientService],
          [stateSyncMod.StateSyncClientService, StubStateSyncClientService],
          uiStorageMod.UiStorageService,
          [uiSessionsMod.UiSessionManagerService, StubUiSessionManagerService],
          [chatControlUi.UiChatControlService, StubUiChatControlService],
          [chatQueueUi.UiChatQueueService, StubUiChatQueueService],
          di.createDescriptor(chatComposerUi.UiComposerService, sessionId),
        ]);
        root.setup(() => {
          chatComposerUi.useComposerQueueDelivery();
        });
        await root.ready();

        const composer = root.get(chatComposerUi.UiComposerService);

        // Case 1: Idle with failed message returned to pending -> Resume queue must call chatControl.resume()
        expect(await composer.send([])).toBe(true);
        expect(resumeSpy).toHaveBeenCalledTimes(1);
        expect(steerQueuedSpy).not.toHaveBeenCalled();

        // Case 2: Running with pending items -> empty send steers queued items, does not call resume()
        running.value = true;
        expect(await composer.send([])).toBe(true);
        expect(resumeSpy).toHaveBeenCalledTimes(1);
        expect(steerQueuedSpy).toHaveBeenCalledWith(0);

        // Case 3: Idle with empty pending and non-empty queue -> falls back to steerQueued(0)
        running.value = false;
        pendingItems.value = [];
        queueItems.value = [
          llmMod.UserMessage.create({
            content: [llmMod.TextBlock.create({ text: "queued followup" })],
          }),
        ];
        expect(await composer.send([])).toBe(true);
        expect(resumeSpy).toHaveBeenCalledTimes(1);
        expect(steerQueuedSpy).toHaveBeenCalledTimes(2);
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
    }
  });
});
