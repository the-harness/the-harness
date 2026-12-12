# @harness/executor-manager

```ts
export const ExecutorModuleContract; // load

export type RemoteExecutorId = Branded<"RemoteExecutorId">;

export type ExecutorConnectionStatus = "idle" | "connecting" | "connected" | "error";

export interface ExecutorState {
  readonly executorId: RemoteExecutorId;
  readonly status: ExecutorConnectionStatus;
  readonly error?: string;
}

/** Extensible: external executor adapters provide Transport descriptors and connection lifecycle. */
export interface ExecutorRegistration {
  readonly executorId: RemoteExecutorId;
  readonly transport: ServiceConstructor<TransportClient> | Descriptor<TransportClient>;
  connect?(transport: TransportClient): Promise<void> | void;
  onDisconnect?(transport: TransportClient, listener: (error?: string) => void): () => void;
  dispose?(): Promise<void> | void;
}

export interface ExecutorScopeOptions {
  readonly services?: ServiceEntries;
  readonly parent?: Scope;
}

export class ExecutorService {
  readonly executors: ComputedRef<readonly ExecutorState[]>;
  register(registration: ExecutorRegistration): void;
  use(registration: ExecutorRegistration): void; // registers in the current EffectScope and unregisters on dispose
  unregister(executorId: RemoteExecutorId): Promise<void>;
  connect(executorId: RemoteExecutorId): Promise<void>;
  list(): readonly ExecutorState[];
  get(executorId: RemoteExecutorId): ExecutorState | undefined;
  resolve(executorId: RemoteExecutorId): Promise<TransportClient>;
  scope(executorId: RemoteExecutorId, options?: ExecutorScopeOptions): Promise<Scope>; // creates an isolated DI child scope with a shared TransportClient mounted
  load(executorId: RemoteExecutorId, descriptor: RemotePackageDescriptor): Promise<void>; // idempotently loads a remote module (deduplicated by id@revision)
}
```
