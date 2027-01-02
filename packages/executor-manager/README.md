# @harness/executor-manager

```ts
export type RemoteExecutorId = Branded<"RemoteExecutorId">;

export class ExecutorTarget {
  readonly executorId: RemoteExecutorId | "local";
  readonly cwd: string;
  readonly prefix?: string;
  constructor(executorId: RemoteExecutorId | "local", cwd: string, prefix?: string);
}

export class ExecutorTargets {
  readonly targets: readonly ExecutorTarget[];
  constructor(targets: readonly ExecutorTarget[]);
}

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

export class ExecutorManager {
  readonly executors: ShallowReactive<ReadonlyMap<RemoteExecutorId, ExecutorState>>;
  register(registration: ExecutorRegistration): void;
  use(registration: ExecutorRegistration): void; // registers in the current EffectScope and unregisters on dispose
  unregister(executorId: RemoteExecutorId): Promise<void>;
  openSession(executorId: RemoteExecutorId, signal: AbortSignal, options?: { readonly cwd?: string }): AsyncIterable<Descriptor<TransportClient>>; // keeps a session route alive until aborted
  connect(executorId: RemoteExecutorId): Promise<void>; // ensures the transport connection to the executor is established
  load(executorId: RemoteExecutorId, descriptor: RemotePackageDescriptor): Promise<void>; // idempotently loads a remote module (deduplicated by id@revision)
  getRpcClient<T extends RpcEndpoints>(executorId: RemoteExecutorId, contract: RpcContract<T>, module?: RemotePackageDescriptor): Promise<RpcClient<T>>; // returns a connection-scoped RPC client cached until disconnect
  getStreamClient<T extends StreamEndpoints>(executorId: RemoteExecutorId, contract: StreamContract<T>, module?: RemotePackageDescriptor): Promise<StreamClient<T>>; // returns a connection-scoped Stream client cached until disconnect
}

interface ToolExecutionTarget {
  readonly cwd: OsFsPath;
  readonly toolName?: string; // original unprefixed tool name when prefixed for multi-executor disambiguation
  readonly prefix?: string; // executor prefix when 2+ targets are active
}
const ToolExecutionTargetField: FieldKey<MessageMeta, ToolExecutionTarget>; // MessageMeta field "core:executor-manager:tool-target"
function resolveToolPath(rawPath: string, cwd: OsFsPath): OsFsPath | undefined; // resolves relative/absolute tool paths against ToolExecutionTarget.cwd

function useExecutorTargets(descriptor: RemotePackageDescriptor, setup: () => void): void;
function sanitizeExecutorToolPrefix(raw: string): string;
const FS_EXECUTOR_MODULE: RemotePackageDescriptor; // "@harness/fs-node/executor@v1"
interface ExecutorOsFsProviderOptions { readonly harnessId?: HarnessId; }
function useExecutorOsFsProvider(options?: ExecutorOsFsProviderOptions): void; // registers OsFsPath provider on FsService for remote executors via persistent clients

// @harness/executor-manager/contract
export const ExecutorModuleContract; // load
export const ExecutorSessionContract; // open yields a route ID and holds it until release
export const ExecutorHostRpcContract; // list, addSsh, remove, connect, listDirectory, createDirectory
export const ExecutorHostStateSyncContract; // executors
export function sanitizeExecutorToolPrefix(raw: string): string;

// @harness/executor-manager/tool-target (also re-exported from ".")
export const ToolExecutionTargetField: FieldKey<MessageMeta, ToolExecutionTarget>; // MessageMeta field "core:executor-manager:tool-target"
export function resolveToolPath(rawPath: string, cwd: OsFsPath): OsFsPath | undefined; // resolves relative/absolute tool paths against ToolExecutionTarget.cwd

// @harness/executor-manager/ui
export function createExecutorPickerBackend(executorHostRpc: RpcClient<typeof ExecutorHostRpcContract>, executorId: RemoteExecutorId): FilePickerBackend;
export function promptAndAddSshExecutor(quickInput: UiQuickInputService, executorHostRpc: RpcClient<typeof ExecutorHostRpcContract>, notifications?: UiNotificationService): Promise<ExecutorHostEntry | undefined>;
```
