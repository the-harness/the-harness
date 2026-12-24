```ts
// @harness/fs
type FsExecutorId = Branded<"RemoteExecutorId">;

// Extensible: concrete and virtual filesystem path variants extend FsPath.
abstract class FsPath extends ExtensibleVariants {
  readonly harnessId?: HarnessId; // Owning HarnessId, or undefined for Surface-local paths
  abstract readonly basename: string; // Offline-available short name
  abstract readonly display: string; // Offline-available display path
  get key(): string; // Canonical identity key
  equals(other: FsPath): boolean;
  relativeTo(root: FsPath): string | undefined; // Default: "" if equal, else undefined
  isWithin(root: FsPath): boolean; // Default: relativeTo(root) !== undefined
}

// create() auto-detects POSIX/Win32 syntax, validates, and lexically normalizes path.
class OsFsPath extends FsPath {
  readonly harnessId: HarnessId;
  readonly executorId?: FsExecutorId; // undefined = Harness local OS
  readonly path: string; // Lexically normalized POSIX, Windows drive, or UNC path
  override get basename(): string;
  override get display(): string;
  override get key(): string;
  join(...segments: readonly string[]): OsFsPath;
  override relativeTo(root: FsPath): string | undefined; // POSIX "/" relative path, or undefined if outside root
}

interface FsCapabilities {
  readonly read: boolean;
  readonly write: boolean;
  readonly watch: boolean;
  readonly listDir: boolean;
}

// Extensible: backend adapters and plugins extend FsErrorReason (or its core subclasses).
abstract class FsErrorReason extends ExtensibleVariants {}
class FsNotFoundError extends FsErrorReason { readonly path: FsPath; }
class FsAlreadyExistsError extends FsErrorReason { readonly path: FsPath; }
class FsPermissionError extends FsErrorReason { readonly path: FsPath; readonly readonly?: boolean; }
class FsConflictError extends FsErrorReason { readonly path: FsPath; readonly actualVersion?: string; }
class FsCrossTargetError extends FsErrorReason { readonly from: FsPath; readonly to: FsPath; }
class FsUnsupportedError extends FsErrorReason { readonly path: FsPath; }
class FsOfflineError extends FsErrorReason { readonly path?: FsPath; readonly notFound?: boolean; }
class FsTooLargeError extends FsErrorReason { readonly path: FsPath; readonly size: number; readonly maxBytes: number; }
class FsInvalidPathError extends FsErrorReason { readonly path?: FsPath; }

class FsError extends Error {
  readonly reason: FsErrorReason;
  constructor(reason: FsErrorReason, message?: string, options?: ErrorOptions);
}

interface FsOperations<P = FsPath> {
  stat(path: P, signal?: AbortSignal): Promise<FsStat>; // FsStat.writable replaces checkWritable()
  read(path: P, options?: FsReadOptions, signal?: AbortSignal): Promise<FsReadResult>;
  write?(path: P, bytes: Uint8Array, options?: FsWriteOptions, signal?: AbortSignal): Promise<FsWriteResult>; // { create?, overwrite?, expectedVersion? }
  readStream?(path: P, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  writeStream?(path: P, stream: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<FsWriteResult>;
  readDir?(path: P, options?: FsReadDirOptions, signal?: AbortSignal): Promise<FsReadDirResult<P>>;
  mkdir?(path: P, signal?: AbortSignal): Promise<void>;
  rename?(from: P, to: P, options?: { readonly expectedVersion?: string }, signal?: AbortSignal): Promise<{ readonly path: P; readonly version?: string }>;
  delete?(path: P, options?: { readonly recursive?: boolean }, signal?: AbortSignal): Promise<boolean>;
  realpath?(path: P, signal?: AbortSignal): Promise<P>;
  watch?(targets: readonly FsWatchTarget<P>[], signal?: AbortSignal): AsyncIterable<FsWatchEvent<P>>;
  grep?(path: P, options: FsGrepOptions, signal?: AbortSignal): Promise<FsGrepResult<P>>; // Optional; FsService falls back to readDir+read
  glob?(path: P, options: FsGlobOptions, signal?: AbortSignal): Promise<FsGlobResult<P>>; // Optional; FsService falls back to readDir
}

// Extensible: backend adapters and plugins register providers for concrete FsPath variants.
interface FsProvider<P extends FsPath = FsPath> extends FsOperations<P> {
  readonly type: VariantConstructor<P>;
  match?(path: P): boolean;
  capabilities(path: P, signal?: AbortSignal): Promise<FsCapabilities> | FsCapabilities;
}

class FsService implements Required<FsOperations<FsPath>> {
  constructor(options?: { readonly allowFallbackForwarding?: boolean });
  useProvider<P extends FsPath>(provider: FsProvider<P>): void; // Dispatches by provider.type inheritance depth
  capabilities(path: FsPath, signal?: AbortSignal): Promise<FsCapabilities>;
}

const FsRpcContract: RpcContract<...>; // Polymorphic X<->Z FS RPC contract returning FsRpcOutcome
const FsStreamContract: StreamContract<...>; // Polymorphic X<->Z FS watch stream contract

// @harness/fs/access
class FsAccessResource extends AccessResource {
  readonly path: FsPath;
  override parents(): readonly AccessResource[]; // OsFsPath walks path.join("..") up to filesystem root
}
class FsReadCapability extends AccessCapability {}
class FsWriteCapability extends AccessCapability {} // Implies FsReadCapability
function useFsPathAccess(): (meta: TransportMeta, capability: AccessCapability, target: FsPath, options?: { readonly entryMutation?: boolean; readonly signal?: AbortSignal }) => Promise<void>;

// @harness/fs/setups
interface FsHandlersOptions {
  readonly harnessId?: HarnessId;
}
function useFsHandlers(options?: FsHandlersOptions): void; // Register FsRpcContract & FsStreamContract handlers with FsAccessResource physical-path guards

// @harness/fs/ui
function useHarnessFsProvider(options?: HarnessFsProviderOptions): void; // Forward FsPath via UiGatewayService.scope(harnessId), caching executor capabilities only for AllAccessCapabilities callers
```
