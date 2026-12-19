```ts
class StateSyncClientService {
  use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T>; // Obtain ref-counted shared client for contract in current EffectScope; releases (including sync streams) when last consumer Scope ends
}

class StateSyncServerService {
  useHandlers<T extends StateSyncEndpoints>(contract: StateSyncContract<T>, hosts: StateSyncHosts<T>): void; // Register host resolvers for each endpoint in current EffectScope; closes sync streams for this registration when Scope ends
}

function streamStateSyncHost<TSnapshot, TFrame>(
  host: Pick<StateSyncHost<TSnapshot, TFrame>, "snapshot" | "subscribe">,
  signal: AbortSignal,
): AsyncGenerator<StateSyncStreamMessage<TSnapshot, TFrame>>; // Sends snapshot first, then pushes updates; removes listener on unsubscribe

function watchPublish(track: () => void, publish: () => void): () => boolean; // Synchronously calls publish when tracked dependencies change; new changes during publish are republished in order after it returns; return value indicates whether publishing is active

// Extensible interface: server host for custom synced data structures
interface StateSyncHost<TSnapshot = unknown, TFrame = unknown, TPatch = unknown> {
  snapshot(): TSnapshot; // Published state
  subscribe(listener: (frame: TFrame) => void): () => void; // Synchronous host writes inside listener are published after the current frame finishes
  apply?(patch: TPatch): unknown;
}

// Extensible interface: custom sync endpoint integrated into StateSyncContract
interface StateSyncEndpoint<
  TClient = unknown,
  THost extends StateSyncHost<any, any, any> = StateSyncHost<any, any, any>,
  TPatch = unknown,
> {
  readonly kind: string;
  readonly writable: boolean; // Patch routing rejects writes when false
  createClient(transport: TransportClient, paths: StateSyncClientPaths): TClient; // Called in active EffectScope; must release resources when Scope stops
}

type ReadonlySyncedArrayHost<T, TWire = unknown> = Pick<SyncedArrayHost<T, TWire>, "snapshot" | "subscribe"> & { readonly items: readonly T[] }; // Server host for read-only array endpoint

interface ReadonlySyncedArrayClient<T> {
  readonly items: readonly T[];
  readonly synced: boolean; // First server snapshot (including empty) has been applied
}

class SyncedArrayClient<T> implements ReadonlySyncedArrayClient<T> {
  readonly items: T[]; // Local writes are automatically sent as patches
  readonly pendingCount: number; // Number of local patches not yet acknowledged by server (non-reactive)
}

interface ReadonlySyncedRecordClient<T> {
  readonly items: ReadonlyMap<string, T>;
  readonly synced: boolean;
  get(key: string): T | undefined;
}

interface ReadonlySyncedValueClient<T> {
  readonly value: T | undefined;
  readonly synced: boolean;
}

const stateSync: {
  array<T extends z.ZodTypeAny, W extends boolean = false>(item: T, options?: { writable?: W; initialItems?: readonly z.infer<T>[] }): StateSyncArrayEndpoint<T, W>; // Ordered array sync endpoint; client is writable SyncedArrayClient when writable
  value<T extends z.ZodTypeAny>(schema: T): StateSyncValueEndpoint<T>; // Read-only single-value sync endpoint
  record<T extends z.ZodTypeAny>(value: T): StateSyncRecordEndpoint<T>; // Read-only sparse key-value map sync endpoint
};
```
