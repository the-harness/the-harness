import { CwdService } from "@harness/cwd";
import {
  createDescriptor,
  CurrentScope,
  inject,
  optionalInject,
  type Descriptor,
  type Scope,
  type ServiceConstructor,
  type ServiceEntry,
} from "@harness/di";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { RemotePackageDescriptor } from "@harness/remote-package/types";
import {
  type RpcClient,
  type RpcContract,
  type RpcEndpoints,
  RpcClientService,
} from "@harness/rpc";
import {
  type StreamClient,
  type StreamContract,
  type StreamEndpoints,
  StreamClientService,
} from "@harness/stream";
import { ToolCallService } from "@harness/tool-call";
import { TransportClient, type TransportCallOptions, type TransportPayload } from "@harness/transport";
import { onScopeDispose, shallowReactive, watch, type ShallowReactive } from "reactivity";
import {
  ExecutorModuleContract,
  ExecutorSessionContract,
  sanitizeExecutorToolPrefix,
  type RemoteExecutorId,
} from "./contract.ts";
import {
  buildToolExecutionTarget,
  TargetToolCallService,
  useLocalToolTargetFallback,
  useToolTargetRegistry,
} from "./target-tools.ts";

export {
  AddSshExecutorInputSchema,
  ExecutorHostEntrySchema,
  ExecutorHostRpcContract,
  ExecutorHostStateSyncContract,
  ExecutorModuleContract,
  ExecutorSessionContract,
  sanitizeExecutorToolPrefix,
  type AddSshExecutorInput,
  type ExecutorHostEntry,
} from "./contract.ts";
export {
  resolveToolPath,
  ToolExecutionTargetField,
  ToolExecutionTargetSchema,
  type ToolExecutionTarget,
} from "./tool-target.ts";
export {
  FS_EXECUTOR_MODULE,
  useExecutorOsFsProvider,
  type ExecutorOsFsProviderOptions,
} from "./fs-provider.ts";

export interface ExecutorTargetEntry {
  readonly executorId: RemoteExecutorId | "local";
  readonly cwd: string;
  readonly prefix?: string;
}

export class ExecutorTarget {
  readonly executorId: RemoteExecutorId | "local";
  readonly cwd: string;
  readonly prefix?: string;
  constructor(executorId: RemoteExecutorId | "local", cwd: string, prefix?: string) {
    this.executorId = executorId;
    this.cwd = cwd;
    this.prefix = prefix;
  }
}

export class ExecutorTargets {
  readonly targets: readonly ExecutorTarget[];
  constructor(targets: readonly ExecutorTarget[]) {
    this.targets = targets;
  }
}

export type ExecutorConnectionStatus = "idle" | "connecting" | "connected" | "error";

export type { RemoteExecutorId } from "./contract.ts";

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

interface ExecutorConnection {
  readonly scope: Scope;
  readonly modules: RpcClient<typeof ExecutorModuleContract>;
  readonly sessions: StreamClient<typeof ExecutorSessionContract>;
  readonly loaded: Map<string, Promise<void>>;
  readonly rpcClients: Map<RpcContract<any>, unknown>;
  readonly streamClients: Map<StreamContract<any>, unknown>;
}

interface ExecutorEntry extends ExecutorState {
  readonly registration: ExecutorRegistration;
  status: ExecutorConnectionStatus;
  error?: string;
  scope?: Scope;
  connection?: Promise<ExecutorConnection>;
}

export class ExecutorManager {
  private readonly currentScope = inject(CurrentScope);
  private readonly entries = shallowReactive(new Map<RemoteExecutorId, ExecutorEntry>());

  get executors(): ShallowReactive<ReadonlyMap<RemoteExecutorId, ExecutorState>> {
    return this.entries;
  }

  constructor() {
    onScopeDispose(() => {
      const entries = [...this.entries.values()];
      this.entries.clear();
      for (const entry of entries) {
        entry.scope?.dispose();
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
      shallowReactive<ExecutorEntry>({ executorId, registration, status: "idle" }),
    );
  }

  use(registration: ExecutorRegistration): void {
    this.register(registration);
    const entry = this.entries.get(registration.executorId);
    onScopeDispose(() => {
      if (this.entries.get(registration.executorId) === entry) {
        void this.unregister(registration.executorId);
      }
    });
  }

  async unregister(executorId: RemoteExecutorId): Promise<void> {
    const existing = this.entries.get(executorId);
    if (!existing) return;
    this.entries.delete(executorId);
    existing.scope?.dispose();
    await existing.registration.dispose?.();
  }

  async *openSession(
    executorId: RemoteExecutorId,
    signal: AbortSignal,
    options?: { readonly cwd?: string },
  ): AsyncIterable<Descriptor<TransportClient>> {
    const { scope, sessions } = await this.connection(executorId);
    signal.throwIfAborted();
    const transport = scope.get(TransportClient);
    for await (const id of sessions.open(options, signal)) {
      yield transport.childScope(id);
    }
  }

  async connect(executorId: RemoteExecutorId): Promise<void> {
    await this.connection(executorId);
  }

  async load(executorId: RemoteExecutorId, descriptor: RemotePackageDescriptor): Promise<void> {
    const conn = await this.connection(executorId);
    await this.loadOnConnection(conn, descriptor);
  }

  getRpcClient<T extends RpcEndpoints>(
    executorId: RemoteExecutorId,
    contract: RpcContract<T>,
    module?: RemotePackageDescriptor,
  ): Promise<RpcClient<T>> {
    return this.getClient(
      executorId,
      "rpcClients",
      contract,
      () => inject(RpcClientService).use(contract),
      module,
    );
  }

  getStreamClient<T extends StreamEndpoints>(
    executorId: RemoteExecutorId,
    contract: StreamContract<T>,
    module?: RemotePackageDescriptor,
  ): Promise<StreamClient<T>> {
    return this.getClient(
      executorId,
      "streamClients",
      contract,
      () => inject(StreamClientService).use(contract),
      module,
    );
  }

  private async getClient<TClient>(
    executorId: RemoteExecutorId,
    cacheKey: "rpcClients" | "streamClients",
    contract: unknown,
    create: () => TClient,
    module?: RemotePackageDescriptor,
  ): Promise<TClient> {
    const conn = await this.connection(executorId);
    if (module) await this.loadOnConnection(conn, module);
    if (conn.scope.isDisposed) throw new Error(`Executor '${executorId}' disconnected`);
    const cache = conn[cacheKey] as Map<unknown, unknown>;
    let client = cache.get(contract);
    if (!client) {
      client = conn.scope.run(create);
      cache.set(contract, client);
    }
    return client as TClient;
  }

  private async loadOnConnection(
    conn: ExecutorConnection,
    descriptor: RemotePackageDescriptor,
  ): Promise<void> {
    const key = `${descriptor.id}@${descriptor.revision}`;
    let pending = conn.loaded.get(key);
    if (!pending) {
      pending = conn.modules.load(descriptor).catch((error) => {
        conn.loaded.delete(key);
        throw error;
      });
      conn.loaded.set(key, pending);
    }
    await pending;
  }

  private async connection(executorId: RemoteExecutorId): Promise<ExecutorConnection> {
    const entry = this.entries.get(executorId);
    if (!entry) throw new Error(`Executor '${executorId}' is not registered`);
    if (entry.connection) return entry.connection;

    const scope = this.currentScope.createChild({ id: `executor:${executorId}` });
    const { promise, resolve, reject } = Promise.withResolvers<ExecutorConnection>();
    scope.onDispose(() => {
      entry.scope = undefined;
      entry.connection = undefined;
      entry.status = entry.error ? "error" : "idle";
      reject(new Error(entry.error ?? `Executor '${executorId}' disconnected`));
    });
    entry.scope = scope;
    entry.connection = promise;
    entry.error = undefined;
    entry.status = "connecting";

    void this.connectTransport(entry, scope).then(resolve, (error) => {
      if (scope.isDisposed) return;
      reject(error);
      entry.error = error instanceof Error ? error.message : String(error);
      scope.dispose();
    });
    return promise;
  }

  private async connectTransport(entry: ExecutorEntry, scope: Scope): Promise<ExecutorConnection> {
    const { registration } = entry;
    scope.provideAll([
      [TransportClient, registration.transport],
      RpcClientService,
      StreamClientService,
    ]);
    await scope.ready();
    const transport = scope.get(TransportClient);
    const stop = registration.onDisconnect?.(transport, (error) => {
      if (scope.isDisposed) return;
      entry.error = error;
      scope.dispose();
    });
    if (stop) scope.onDispose(stop);
    await registration.connect?.(transport);
    const modules = scope.run(() => inject(RpcClientService).use(ExecutorModuleContract));
    const sessions = scope.run(() => inject(StreamClientService).use(ExecutorSessionContract));
    entry.status = "connected";
    return {
      scope,
      modules,
      sessions,
      loaded: new Map(),
      rpcClients: new Map(),
      streamClients: new Map(),
    };
  }
}

class LazyExecutorTransportClient extends TransportClient {
  private readonly currentScope = inject(CurrentScope);
  private disposed = false;
  private pending: Promise<TransportClient> | undefined;
  private readonly executorManager: ExecutorManager;
  private readonly target: ExecutorTarget;
  private readonly descriptor: RemotePackageDescriptor;

  constructor(
    executorManager: ExecutorManager,
    target: ExecutorTarget,
    descriptor: RemotePackageDescriptor,
  ) {
    super();
    this.executorManager = executorManager;
    this.target = target;
    this.descriptor = descriptor;
    onScopeDispose(() => {
      this.disposed = true;
    });
  }

  private resolve(): Promise<TransportClient> {
    if (this.disposed) {
      return Promise.reject(new Error("transport disposed"));
    }
    if (this.pending) return this.pending;

    const executorId = this.target.executorId as RemoteExecutorId;
    const scope = this.currentScope.createChild({
      id: `executor-session:${this.target.executorId}`,
    });
    const controller = new AbortController();
    const { promise, resolve, reject } = Promise.withResolvers<TransportClient>();
    this.pending = promise;

    scope.onDispose(() => {
      if (this.pending === promise) this.pending = undefined;
      controller.abort();
      reject(new Error(`Executor '${executorId}' disconnected`));
    });

    void (async () => {
      try {
        await this.executorManager.load(executorId, this.descriptor);
        controller.signal.throwIfAborted();
        for await (const transport of this.executorManager.openSession(
          executorId,
          controller.signal,
          { cwd: this.target.cwd },
        )) {
          scope.provideAll([[TransportClient, transport]]);
          scope.run(() => {
            watch(
              () => this.executorManager.executors.get(executorId)?.status,
              (status) => {
                if (status !== "connected") scope.dispose();
              },
              { flush: "sync", immediate: true },
            );
          });
          await scope.ready();
          controller.signal.throwIfAborted();
          resolve(scope.get(TransportClient));
        }
        reject(new Error(`Executor session closed before opening: ${this.target.executorId}`));
      } catch (error) {
        reject(error);
      } finally {
        scope.dispose();
      }
    })();

    return promise;
  }

  override async call(
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    return (await this.resolve()).call(route, options);
  }

  override async *stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    const transport = await this.resolve();
    yield* transport.stream(route, options);
  }
}

/** Run setup once per configured ExecutorTarget in an isolated child Scope with local CwdService or lazy remote TransportClient, prefixing tools when 2+ targets are active and stamping ToolExecutionTargetField onto ToolResultMessage.meta. */
export function useExecutorTargets(descriptor: RemotePackageDescriptor, setup: () => void): void {
  const configured = optionalInject(ExecutorTargets)?.targets;
  const single = optionalInject(ExecutorTarget);
  const targets = configured && configured.length > 0 ? configured : single ? [single] : undefined;
  const parentToolCall = optionalInject(ToolCallService);
  const identity = optionalInject(HarnessIdentityService);

  if (!targets) {
    if (parentToolCall) {
      const parentCwd = optionalInject(CwdService);
      useLocalToolTargetFallback(parentToolCall, () =>
        buildToolExecutionTarget(identity, parentCwd?.cwd),
      );
    }
    setup();
    return;
  }

  const parentScope = inject(CurrentScope);
  const executorManager = targets.some((t) => t.executorId !== "local")
    ? inject(ExecutorManager)
    : undefined;
  const registry = parentToolCall ? useToolTargetRegistry(parentToolCall) : undefined;
  const used = new Set<string>();
  for (const target of targets) {
    let prefix: string | undefined;
    if (targets.length > 1) {
      const base = sanitizeExecutorToolPrefix(target.prefix ?? target.executorId);
      prefix = base;
      let suffix = 2;
      while (used.has(prefix)) prefix = `${base}_${suffix++}`;
      used.add(prefix);
    }
    const providers: ServiceEntry[] = [
      createDescriptor(ExecutorTarget, target.executorId, target.cwd, target.prefix),
      ...(target.executorId === "local"
        ? [createDescriptor(CwdService, target.cwd)]
        : [
            [
              TransportClient,
              createDescriptor(LazyExecutorTransportClient, executorManager!, target, descriptor),
            ] as ServiceEntry,
            RpcClientService,
            StreamClientService,
          ]),
    ];
    if (parentToolCall && registry) {
      const activePrefix = prefix;
      providers.push([
        ToolCallService,
        createDescriptor(
          TargetToolCallService,
          parentToolCall,
          registry,
          (toolName) =>
            buildToolExecutionTarget(
              identity,
              target.cwd,
              target.executorId,
              activePrefix ? { toolName, prefix: activePrefix } : undefined,
            ),
          activePrefix ? { name: activePrefix, cwd: target.cwd } : undefined,
        ),
      ]);
    }
    const child = parentScope.createChild({
      id: `executor-target:${prefix ?? target.executorId}`,
    });
    child.provideAll(providers);
    onScopeDispose(() => child.dispose());
    child.setup(setup);
    void child.ready();
  }
}
