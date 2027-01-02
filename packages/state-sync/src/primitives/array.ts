import { isReactive, onScopeDispose, shallowReactive, shallowRef } from "reactivity";
import type { z } from "zod";
import {
  assertActiveScope,
  connectStreamEndpoint,
  createScopedPatchSender,
  watchPublish,
  type StateSyncEndpoint,
} from "../contract.ts";
import { isWireEqual } from "./codec.ts";
import {
  applyArrayOps,
  diffArray,
  resolveCodec,
  type ArrayPatch,
  type ArraySnapshot,
  type ArraySyncFrame,
  type ResolvedCodec,
  type SyncedArrayCodecOptions,
} from "./arrayDiff.ts";

export type ArrayPatchSender<TWire = unknown> = (patch: ArrayPatch<TWire>) => unknown;
export type ArraySyncListener<TWire = unknown> = (frame: ArraySyncFrame<TWire>) => void;

export type ReadonlySyncedArrayHost<T, TWire = unknown> = Pick<
  SyncedArrayHost<T, TWire>,
  "snapshot" | "subscribe"
> & { readonly items: readonly T[] };

export interface ReadonlySyncedArrayClient<T> {
  readonly items: readonly T[];
  readonly synced: boolean;
}

export interface SyncedArrayClientOptions<T, TWire = unknown> extends SyncedArrayCodecOptions<
  T,
  TWire
> {
  readonly initialItems?: readonly T[];
  readonly send?: ArrayPatchSender<TWire>;
}

function makeCachingCodec<T, TWire>(
  codec: ResolvedCodec<T, TWire>,
  sources: readonly (readonly T[])[],
): ResolvedCodec<T, TWire> {
  const byId = new Map<string, T[]>();
  for (const list of sources) {
    for (const candidate of list) {
      const id = codec.getId(candidate);
      const candidates = byId.get(id);
      if (candidates === undefined) byId.set(id, [candidate]);
      else candidates.push(candidate);
    }
  }
  const reuse = (id: string, raw: TWire): T | undefined =>
    byId.get(id)?.find((candidate) => isWireEqual(codec.serialize(candidate), raw));
  return {
    ...codec,
    deserialize: (raw: TWire, id?: string): T => {
      if (id !== undefined) {
        const cached = reuse(id, raw);
        if (cached !== undefined) return cached;
      }
      const deserialized = codec.deserialize(raw, id);
      return id === undefined
        ? (reuse(codec.getId(deserialized), raw) ?? deserialized)
        : deserialized;
    },
  };
}

function arraysIdentical<T>(
  a: readonly T[],
  b: readonly T[],
  isEqual: (x: T, y: T) => boolean,
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!isEqual(a[i]!, b[i]!)) return false;
  }
  return true;
}

function isSyncFrame<TWire>(value: unknown): value is ArraySyncFrame<TWire> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ArraySyncFrame<TWire>).rev === "number" &&
    Array.isArray((value as ArraySyncFrame<TWire>).ops)
  );
}

export class SyncedArrayHost<T, TWire = unknown> {
  readonly items: T[];

  private readonly codec: ResolvedCodec<T, TWire>;
  private readonly scope = assertActiveScope("SyncedArrayHost");
  private readonly listeners = new Set<ArraySyncListener<TWire>>();
  private readonly isPublishing: () => boolean;
  private _rev = 0;
  private published: T[];
  private applyingOpId: string | undefined;
  private appliedFrame: ArraySyncFrame<TWire> | undefined;

  constructor(
    itemsOrOptions?: T[] | SyncedArrayCodecOptions<T, TWire>,
    options?: SyncedArrayCodecOptions<T, TWire>,
  ) {
    const hasItems = Array.isArray(itemsOrOptions);
    this.codec = resolveCodec(hasItems ? options : itemsOrOptions);
    if (hasItems) {
      this.items = isReactive(itemsOrOptions) ? itemsOrOptions : shallowReactive(itemsOrOptions);
    } else {
      this.items = shallowReactive<T[]>([]);
    }
    this.published = [...this.items];
    this.isPublishing = watchPublish(
      () => void [...this.items],
      () => this.publish(),
    );
    onScopeDispose(() => this.listeners.clear());
  }

  get rev(): number {
    return this._rev;
  }

  snapshot(): ArraySnapshot<TWire> {
    return {
      rev: this._rev,
      items: this.published.map((item) => this.codec.serialize(item)),
    };
  }

  apply(patch: ArrayPatch<TWire>): ArraySyncFrame<TWire> {
    if (!this.scope.active) throw new Error("SyncedArrayHost is disposed");
    if (this.isPublishing())
      throw new Error("SyncedArrayHost cannot apply a patch while publishing");
    const next = applyArrayOps(
      this.published,
      patch.ops,
      makeCachingCodec(this.codec, [this.published]),
    );
    if (diffArray(this.published, next, this.codec).length > 0) {
      this.applyingOpId = patch.opId;
      try {
        this.items.splice(0, this.items.length, ...next);
      } finally {
        this.applyingOpId = undefined;
      }
      const applied = this.appliedFrame;
      this.appliedFrame = undefined;
      if (applied !== undefined) return applied;
    }
    const frame: ArraySyncFrame<TWire> = { rev: this._rev, ops: [], opId: patch.opId };
    this.emit(frame);
    return frame;
  }

  subscribe(listener: ArraySyncListener<TWire>): () => void {
    if (!this.scope.active) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private publish(): void {
    const current = [...this.items];
    const ops = diffArray(this.published, current, this.codec);
    if (ops.length === 0) return;
    this.published = current;
    this._rev += 1;
    const opId = this.applyingOpId;
    this.applyingOpId = undefined;
    const frame: ArraySyncFrame<TWire> =
      opId === undefined ? { rev: this._rev, ops } : { rev: this._rev, ops, opId };
    if (opId !== undefined) this.appliedFrame = frame;
    this.emit(frame);
  }

  private emit(frame: ArraySyncFrame<TWire>): void {
    for (const listener of Array.from(this.listeners)) {
      listener(frame);
    }
  }
}

export class SyncedArrayClient<T, TWire = unknown> implements ReadonlySyncedArrayClient<T> {
  readonly items: T[];

  private readonly codec: ResolvedCodec<T, TWire>;
  private readonly scope = assertActiveScope("SyncedArrayClient");
  private readonly _synced = shallowRef(false);
  private readonly send: ArrayPatchSender<TWire> | undefined;
  private readonly inflight: ArrayPatch<TWire>[] = [];
  private readonly acceptedRevs = new Map<string, number>();
  private rev = 0;
  private serverItems: T[];
  private expectedView: T[];

  constructor(options: SyncedArrayClientOptions<T, TWire> = {}) {
    this.codec = resolveCodec(options);
    this.send = options.send;
    const initial = options.initialItems ? [...options.initialItems] : [];
    this.items = shallowReactive<T[]>([...initial]);
    this.serverItems = [...initial];
    this.expectedView = [...initial];

    watchPublish(
      () => void [...this.items],
      () => {
        const current = [...this.items];
        const ops = diffArray(this.expectedView, current, this.codec);
        if (ops.length === 0) return;
        this.expectedView = current;
        const patch: ArrayPatch<TWire> = { opId: crypto.randomUUID(), ops };
        this.inflight.push(patch);
        this.dispatchPatch(patch);
      },
    );

    onScopeDispose(() => {
      this.inflight.length = 0;
      this.acceptedRevs.clear();
    });
  }

  get synced(): boolean {
    return this._synced.value;
  }

  get pendingCount(): number {
    return this.inflight.length;
  }

  reset(snapshot: ArraySnapshot<TWire>): void {
    if (!this.scope.active) return;
    const codecWithCache = makeCachingCodec(this.codec, [this.items, this.serverItems]);
    this.rev = snapshot.rev;
    this.serverItems = snapshot.items.map((raw) => codecWithCache.deserialize(raw));
    for (const [opId, rev] of this.acceptedRevs) {
      if (rev <= snapshot.rev) this.removeInflight(opId);
    }
    this.reconcile();
    this._synced.value = true;
  }

  receive(frame: ArraySyncFrame<TWire>): void {
    if (!this.scope.active) return;
    const removedInflight = frame.opId !== undefined ? this.removeInflight(frame.opId) : false;

    if (frame.rev <= this.rev) {
      if (removedInflight) {
        this.reconcile();
      }
      return;
    }

    if (frame.ops.length > 0) {
      const codecWithCache = makeCachingCodec(this.codec, [this.items, this.serverItems]);
      this.serverItems = applyArrayOps(this.serverItems, frame.ops, codecWithCache);
    }
    this.rev = frame.rev;
    this.reconcile();
  }

  private dispatchPatch(patch: ArrayPatch<TWire>): void {
    const send = this.send;
    if (send === undefined) {
      return;
    }
    try {
      const result = send(patch);
      if (result !== null && typeof result === "object" && "then" in result) {
        void Promise.resolve(result).then(
          (resolved) => this.acknowledge(patch.opId, resolved),
          () => {
            if (this.removeInflight(patch.opId)) {
              this.reconcile();
            }
          },
        );
      } else {
        this.acknowledge(patch.opId, result);
      }
    } catch {
      if (this.removeInflight(patch.opId)) {
        this.reconcile();
      }
    }
  }

  // The reply can overtake earlier stream frames, so only the stream or a later snapshot advances the confirmed state.
  private acknowledge(opId: string, result: unknown): void {
    if (!this.scope.active || !isSyncFrame<TWire>(result)) return;
    if (result.rev <= this.rev) {
      if (this.removeInflight(opId)) this.reconcile();
    } else if (this.inflight.some((entry) => entry.opId === opId)) {
      this.acceptedRevs.set(opId, result.rev);
    }
  }

  private removeInflight(opId: string): boolean {
    this.acceptedRevs.delete(opId);
    const idx = this.inflight.findIndex((entry) => entry.opId === opId);
    if (idx === -1) return false;
    this.inflight.splice(idx, 1);
    return true;
  }

  private reconcile(): void {
    const codecWithCache = makeCachingCodec(this.codec, [this.items, this.serverItems]);
    let nextView = [...this.serverItems];
    for (const patch of this.inflight) {
      nextView = applyArrayOps(nextView, patch.ops, codecWithCache);
    }
    this.expectedView = [...nextView];
    if (arraysIdentical(this.items, nextView, this.codec.isEqual)) {
      return;
    }
    this.items.splice(0, this.items.length, ...nextView);
  }
}

export interface StateSyncArrayEndpointOptions<T, TWritable extends boolean = false> {
  readonly writable?: TWritable;
  readonly initialItems?: readonly T[];
  readonly getId?: (item: T) => string;
}

export type StateSyncArrayEndpoint<
  T extends z.ZodTypeAny,
  TWritable extends boolean = false,
> = StateSyncEndpoint<
  TWritable extends true ? SyncedArrayClient<z.infer<T>> : ReadonlySyncedArrayClient<z.infer<T>>,
  TWritable extends true ? SyncedArrayHost<z.infer<T>, any> : ReadonlySyncedArrayHost<z.infer<T>>,
  ArrayPatch<any>,
  TWritable
> & {
  readonly kind: "array";
  readonly item: T;
};

export function arrayEndpoint<T extends z.ZodTypeAny, TWritable extends boolean = false>(
  item: T,
  options?: StateSyncArrayEndpointOptions<z.infer<T>, TWritable>,
): StateSyncArrayEndpoint<T, NoInfer<TWritable>> {
  const writable = (options?.writable ?? false) as NoInfer<TWritable>;
  return {
    kind: "array",
    item,
    writable,
    createClient(transport, { rpcPath, streamPath }) {
      const syncClient = new SyncedArrayClient<z.infer<T>>({
        initialItems: options?.initialItems,
        getId: options?.getId,
        send: writable ? createScopedPatchSender(transport, rpcPath) : undefined,
      });
      connectStreamEndpoint<ArraySnapshot<any>, ArraySyncFrame<any>>(
        transport,
        streamPath,
        syncClient,
      );
      return syncClient as any;
    },
  };
}
