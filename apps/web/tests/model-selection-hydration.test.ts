import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import { createDescriptor, Scope } from "@harness/di";
import type { ModelId } from "@harness/model";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import type { ChatModel } from "@harness/model-selection/types";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient, type TransportStreamOptions } from "@harness/transport";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";

class DeferredSnapshotTransport extends TransportClient {
  private readonly resolvers = new Map<string, (snapshot: unknown) => void>();
  private readonly snapshots = new Map<string, unknown>();

  publish(route: string, snapshot: unknown): void {
    this.snapshots.set(route, snapshot);
    const resolve = this.resolvers.get(route);
    if (resolve) {
      this.resolvers.delete(route);
      resolve(snapshot);
    }
  }

  override async call(): Promise<string> {
    return JSON.stringify(undefined);
  }

  override async *stream(
    route: string,
    options: TransportStreamOptions = {},
  ): AsyncIterable<string> {
    const snapshot = this.snapshots.has(route)
      ? this.snapshots.get(route)
      : await new Promise<unknown>((resolve) => {
          const onAbort = () => resolve(undefined);
          options.signal?.addEventListener("abort", onAbort, { once: true });
          this.resolvers.set(route, (value) => {
            options.signal?.removeEventListener("abort", onAbort);
            resolve(value);
          });
        });
    if (options.signal?.aborted) return;
    yield JSON.stringify({ type: "snapshot", snapshot: { value: snapshot } });
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted) resolve();
      else options.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
  }
}

const mockModel: ChatModel = {
  id: brand<ModelId>("mock:model-1"),
  name: "Mock Model 1",
  provider: "mock",
  contextWindow: 128_000,
  maxTokens: 4096,
  capabilities: [],
};

function createTestScope() {
  const scope = Scope.createRoot();
  scope.provide(TransportClient, createDescriptor(DeferredSnapshotTransport));
  scope.provide(RpcClientService, createDescriptor(RpcClientService));
  scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));
  scope.provide(UiStorageService, createDescriptor(UiStorageService));
  scope.provide(UiSessionManagerService, createDescriptor(UiSessionManagerService));
  scope.provide(UiSessionDigestService, createDescriptor(UiSessionDigestService));
  scope.provide(UiModelSelectionService, createDescriptor(UiModelSelectionService));
  return scope;
}

it("falls back to synced root models for new sessions before session sync completes", async () => {
  const scope = createTestScope();
  await scope.ready();
  try {
    const transport = scope.get(TransportClient) as DeferredSnapshotTransport;
    transport.publish("stream:state-sync:modelSelection.models", [mockModel]);

    const modelSelection = scope.get(UiModelSelectionService);
    await modelSelection.ensureModels();

    const session = modelSelection.forSession(brand<SessionId>("session-1"));
    expect(session.models.value).toEqual([mockModel]);
    expect(session.model.value).toBe(mockModel.id);
    await session.ensureModels();
    expect(session.model.value).toBe(mockModel.id);
  } finally {
    scope.dispose();
  }
});

it("awaits initial model sync in ensureModels before reporting empty models", async () => {
  const scope = createTestScope();
  await scope.ready();
  try {
    const transport = scope.get(TransportClient) as DeferredSnapshotTransport;
    const modelSelection = scope.get(UiModelSelectionService);
    const session = modelSelection.forSession(brand<SessionId>("session-empty"));

    let settled = false;
    const pending = session.ensureModels().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    transport.publish("stream:state-sync:modelSelection.models", []);
    await pending;

    expect(settled).toBe(true);
    expect(session.models.value).toEqual([]);
    expect(session.model.value).toBe("");
  } finally {
    scope.dispose();
  }
});
