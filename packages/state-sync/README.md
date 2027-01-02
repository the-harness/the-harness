```ts
interface StateSyncContract<T extends StateSyncEndpoints = StateSyncEndpoints> {
  readonly namespace: string;
  readonly endpoints: {
    readonly [K in keyof T]: T[K] & { readonly readRoute: string } & (T[K]["writable"] extends true ? { readonly writeRoute: string } : {});
  };
}

interface StateSyncContext {
  readonly signal?: AbortSignal;
  readonly meta: TransportMeta;
}

type StateSyncValueFor<E> =
  E extends StateSyncValueEndpoint<infer T> ? z.infer<T> :
  E extends StateSyncArrayEndpoint<infer T, any> ? readonly z.infer<T>[] :
  E extends StateSyncRecordEndpoint<infer T> ? ReadonlyMap<string, z.infer<T>> | Readonly<Record<string, z.infer<T>>> :
  never;

type StateSyncHosts<T extends StateSyncEndpoints> = {
  readonly [K in keyof T]: (ctx: StateSyncContext) => StateSyncHostFor<T[K]> | StateSyncValueFor<T[K]>; // Plain values track reactively in a stream-bound EffectScope via watchPublish
};

function defineStateSyncContract<T extends StateSyncEndpoints>(namespace: string, endpoints: T): StateSyncContract<T>;

class StateSyncClientService {
  use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T>; // Obtain ref-counted shared client for contract in current EffectScope; stops retrying on permanent Unknown/Forbidden stream errors
}

class StateSyncServerService {
  useHandlers<T extends StateSyncEndpoints>(contract: StateSyncContract<T>, hosts: StateSyncHosts<T>): void; // Register host or reactive value resolvers for each endpoint in current EffectScope; closes sync streams when Scope ends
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
  TWritable extends boolean = boolean,
> {
  readonly kind: string;
  readonly writable: TWritable; // Patch routing rejects writes when false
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
  array<T extends z.ZodTypeAny, W extends boolean = false>(item: T, options?: { writable?: W; initialItems?: readonly z.infer<T>[]; getId?: (item: z.infer<T>) => string }): StateSyncArrayEndpoint<T, W>; // Ordered array sync endpoint; client is writable SyncedArrayClient when writable
  value<T extends z.ZodTypeAny>(schema: T): StateSyncValueEndpoint<T>; // Read-only single-value sync endpoint
  record<T extends z.ZodTypeAny>(value: T): StateSyncRecordEndpoint<T>; // Read-only sparse key-value map sync endpoint
};
```
