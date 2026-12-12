import type { Branded } from "@harness/brand";
import {
  CurrentScope,
  createDescriptor,
  inject,
  type Descriptor,
  type Scope,
  type ServiceConstructor,
  type ServiceEntries,
} from "@harness/di";
import type { RemotePackageDescriptor } from "@harness/remote-package/types";
import { defineRpcContract, rpc, RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import {
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import { computed, onScopeDispose, shallowReactive, type ComputedRef } from "reactivity";
import { z } from "zod";

export const ExecutorModuleContract = defineRpcContract("executor-module", {
  load: rpc.call(
    z.object({
      id: z.string().min(1),
      revision: z.string().min(1),
      dependencies: z.record(z.string(), z.string()).optional(),
    }),
    z.void(),
  ),
});

export interface ExecutorScopeOptions {
  readonly services?: ServiceEntries;
  readonly parent?: Scope;
}

export type ExecutorConnectionStatus = "idle" | "connecting" | "connected" | "error";

export type RemoteExecutorId = Branded<"RemoteExecutorId">;

export interface ExecutorState {
  readonly executorId: RemoteExecutorId;
  readonly status: ExecutorConnectionStatus;
  readonly error?: string;
}

// Extensible interface: external executor adapters provide transport descriptors and connection lifecycles.
export interface ExecutorRegistration {
  readonly executorId: RemoteExecutorId;
  readonly transport: ServiceConstructor<TransportClient> | Descriptor<TransportClient>;
  connect?(transport: TransportClient): Promise<void> | void;
  onDisconnect?(transport: TransportClient, listener: (error?: string) => void): () => void;
  dispose?(): Promise<void> | void;
}

class SharedTransportClient extends TransportClient {
  private readonly target: TransportClient;

  constructor(target: TransportClient) {
    super();
    this.target = target;
  }

  override call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
    return this.target.call(route, options);
  }

  override stream(route: string, options?: TransportCallOptions): AsyncIterable<string | Uint8Array> {
    return this.target.stream(route, options);
  }
}

interface ExecutorEntry {
  readonly registration: ExecutorRegistration;
  status: ExecutorConnectionStatus;
  error: string | undefined;
  connScope: Scope | undefined;
  transport: TransportClient | undefined;
  connecting: Promise<TransportClient> | undefined;
  stopDisconnect: (() => void) | undefined;
  readonly loaded: Map<string, Promise<void>>;
}

export class ExecutorService {
  private readonly currentScope = inject(CurrentScope);
  private readonly entries = shallowReactive(new Map<RemoteExecutorId, ExecutorEntry>());

  readonly executors: ComputedRef<readonly ExecutorState[]> = computed(() =>
    [...this.entries.values()].map(({ registration, status, error }) => ({
      executorId: registration.executorId,
      status,
      error,
    })),
  );

  constructor() {
    onScopeDispose(() => {
      const entries = [...this.entries.values()];
      this.entries.clear();
      for (const entry of entries) {
        entry.stopDisconnect?.();
        entry.connScope?.dispose();
        void entry.registration.dispose?.();
      }
    });
  }

  register(registration: ExecutorRegistration): void {
    const { executorId } = registration;
    if (this.entries.has(executorId)) {
      throw new Error(`Executor '${executorId}' is already registered`);
    }
    this.entries.set(
      executorId,
      shallowReactive({
        registration,
        status: "idle",
        error: undefined,
        connScope: undefined,
        transport: undefined,
        connecting: undefined,
        stopDisconnect: undefined,
        loaded: new Map(),
      }),
    );
  }

  use(registration: ExecutorRegistration): void {
    this.register(registration);
    onScopeDispose(() => {
      void this.unregister(registration.executorId);
    });
  }

  async unregister(executorId: RemoteExecutorId): Promise<void> {
    const existing = this.entries.get(executorId);
    if (!existing) return;
    this.entries.delete(executorId);
    existing.stopDisconnect?.();
    existing.stopDisconnect = undefined;
    existing.connScope?.dispose();
    existing.connScope = undefined;
    existing.transport = undefined;
    existing.loaded.clear();
    await existing.registration.dispose?.();
  }

  async connect(executorId: RemoteExecutorId): Promise<void> {
    await this.resolve(executorId);
  }

  list(): readonly ExecutorState[] {
    return this.executors.value;
  }

  get(executorId: RemoteExecutorId): ExecutorState | undefined {
    const entry = this.entries.get(executorId);
    if (!entry) return undefined;
    return {
      executorId: entry.registration.executorId,
      status: entry.status,
      error: entry.error,
    };
  }

  async resolve(executorId: RemoteExecutorId): Promise<TransportClient> {
    const entry = this.entries.get(executorId);
    if (!entry) {
      throw new Error(`Executor '${executorId}' is not registered`);
    }
    if (entry.transport) return entry.transport;
    if (entry.connecting) return entry.connecting;

    entry.status = "connecting";
    entry.error = undefined;

    const pending = this.connectTransport(executorId, entry).finally(() => {
      if (entry.connecting === pending) {
        entry.connecting = undefined;
      }
    });

    entry.connecting = pending;
    return pending;
  }

  async scope(executorId: RemoteExecutorId, options: ExecutorScopeOptions = {}): Promise<Scope> {
    const transport = await this.resolve(executorId);
    const parentScope = options.parent ?? (this.currentScope as unknown as Scope);
    const child = parentScope.createChild({ id: `executor:${executorId}` });
    try {
      child.provideAll([
        [TransportClient, createDescriptor(SharedTransportClient, transport)],
        RpcClientService,
        StreamClientService,
        StateSyncClientService,
        ...(options.services ?? []),
      ]);
      await child.ready();
      return child;
    } catch (error) {
      child.dispose();
      throw error;
    }
  }

  async load(executorId: RemoteExecutorId, descriptor: RemotePackageDescriptor): Promise<void> {
    const entry = this.entries.get(executorId);
    if (!entry) {
      throw new Error(`Executor '${executorId}' is not registered`);
    }
    const transport = await this.resolve(executorId);
    const key = `${descriptor.id}@${descriptor.revision}`;
    let pending = entry.loaded.get(key);
    if (!pending) {
      const tempScope = (this.currentScope as unknown as Scope).createChild({
        id: `executor-load:${executorId}:${descriptor.id}`,
      });
      pending = (async () => {
        try {
          tempScope.provideAll([
            [TransportClient, createDescriptor(SharedTransportClient, transport)],
            RpcClientService,
          ]);
          await tempScope.ready();
          const client = tempScope.run(() => inject(RpcClientService).use(ExecutorModuleContract));
          await client.load(descriptor);
        } finally {
          tempScope.dispose();
        }
      })().catch((err) => {
        entry.loaded.delete(key);
        throw err;
      });
      entry.loaded.set(key, pending);
    }
    await pending;
  }

  private async connectTransport(
    executorId: RemoteExecutorId,
    entry: ExecutorEntry,
  ): Promise<TransportClient> {
    const connScope = (this.currentScope as unknown as Scope).createChild({
      id: `executor-conn:${executorId}`,
    });
    let stopDisconnect: (() => void) | undefined;
    try {
      connScope.provideAll([[TransportClient, entry.registration.transport]]);
      await connScope.ready();
      const transport = connScope.get(TransportClient);
      stopDisconnect = entry.registration.onDisconnect?.(transport, (error) => {
        if (this.entries.get(executorId) !== entry) return;
        entry.stopDisconnect?.();
        entry.stopDisconnect = undefined;
        entry.connScope = undefined;
        entry.transport = undefined;
        entry.loaded.clear();
        entry.status = error ? "error" : "idle";
        entry.error = error;
        connScope.dispose();
      });
      await entry.registration.connect?.(transport);
      if (this.entries.get(executorId) !== entry) {
        throw new Error(`Executor '${executorId}' was unregistered while connecting`);
      }
      entry.connScope = connScope;
      entry.transport = transport;
      entry.stopDisconnect = stopDisconnect;
      entry.status = "connected";
      entry.error = undefined;
      return transport;
    } catch (error) {
      stopDisconnect?.();
      connScope.dispose();
      if (this.entries.get(executorId) === entry) {
        entry.status = "error";
        entry.error = error instanceof Error ? error.message : String(error);
      }
      throw error;
    }
  }
}
