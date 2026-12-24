```ts
// @harness/fs-node
class NodeFsService implements Required<FsOperations<string>> {
  get fsInstanceId(): string; // Container-aware instance ID resolved in onServiceInit
}

// @harness/fs-node/errors (also re-exported from @harness/fs-node)
type NodeFsErrorKind =
  | "not-found"
  | "already-exists"
  | "permission"
  | "conflict"
  | "cross-target"
  | "unsupported"
  | "too-large"
  | "invalid-path";

class NodeFsError extends Error {
  readonly kind: NodeFsErrorKind;
  readonly readonly?: boolean;
  readonly actualVersion?: string;
  readonly size?: number;
  readonly maxBytes?: number;
}

const NodeFsRpcContract: RpcContract<...>; // Native-string Z<->W FS RPC contract
const NodeFsStreamContract: StreamContract<...>; // Native-string Z<->W FS watch stream contract
function unwrapNodeFsRpcOutcome<T>(outcome: NodeFsRpcOutcome<T>): T;
function decodeNodeFsStreamError(error: unknown): NodeFsError | undefined;
function nodeFsErrorToFsError(error: NodeFsError | NodeFsErrorPayload, context: NodeFsErrorContext): FsError;

// @harness/fs-node/setups
function useNodeFsHandlers(): void; // Register NodeFsRpcContract & NodeFsStreamContract handlers
function useLocalOsFsProvider(options?: LocalOsFsProviderOptions): void; // Register local OsFsPath provider on FsService

// @harness/fs-node/executor
function setup(): void; // Register NodeFsService & NodeFs handlers on executor root ServerTransport
```
