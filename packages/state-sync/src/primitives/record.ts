import { isReactive, onScopeDispose, shallowReactive, shallowRef } from "reactivity";
import type { z } from "zod";
import {
  assertActiveScope,
  connectStreamEndpoint,
  watchPublish,
  type StateSyncEndpoint,
} from "../contract.ts";
import {
  isWireEqual,
  resolveValueCodec,
  type ResolvedValueCodec,
  type SyncedCodecOptions,
} from "./codec.ts";

export interface RecordSnapshot<TWire = unknown> {
  readonly entries: Record<string, TWire>;
}

export interface RecordSyncFrame<TWire = unknown> {
  readonly type: "patch";
  readonly set?: Record<string, TWire>;
  readonly delete?: readonly string[];
}

export type RecordSyncListener<TWire = unknown> = (frame: RecordSyncFrame<TWire>) => void;

export interface ReadonlySyncedRecordClient<T> {
  readonly items: ReadonlyMap<string, T>;
  readonly synced: boolean;
  get(key: string): T | undefined;
}

export class SyncedRecordHost<T, TWire = unknown> {
  readonly items: Map<string, T>;

  private readonly codec: ResolvedValueCodec<T, TWire>;
  private readonly scope = assertActiveScope("SyncedRecordHost");
  private readonly listeners = new Set<RecordSyncListener<TWire>>();
  private published = new Map<string, TWire>();

  constructor(
    items?: Map<string, T> | Iterable<readonly [string, T]>,
    options?: SyncedCodecOptions<T, TWire>,
  ) {
    this.codec = resolveValueCodec(options);
    if (items instanceof Map) {
      this.items = isReactive(items) ? items : shallowReactive(items);
    } else {
      this.items = shallowReactive(new Map(items));
    }

    for (const [key, value] of this.items) {
      if (value !== undefined) {
        this.published.set(key, this.codec.serialize(value));
      }
    }

    watchPublish(
      () => {
        for (const _ of this.items);
      },
      () => this.publish(),
    );

    onScopeDispose(() => this.listeners.clear());
  }

  snapshot(): RecordSnapshot<TWire> {
    return { entries: Object.fromEntries(this.published) };
  }

  subscribe(listener: RecordSyncListener<TWire>): () => void {
    if (!this.scope.active) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private publish(): void {
    const next = new Map<string, TWire>();
    let set: Record<string, TWire> | undefined;
    let deleted: string[] | undefined;
    for (const [key, value] of this.items) {
      if (value === undefined) continue;
      const wire = this.codec.serialize(value);
      next.set(key, wire);
      if (!this.published.has(key) || !isWireEqual(this.published.get(key), wire)) {
        (set ??= {})[key] = wire;
      }
    }
    for (const key of this.published.keys()) {
      if (!next.has(key)) (deleted ??= []).push(key);
    }
    if (set === undefined && deleted === undefined) return;
    this.published = next;
    const frame: RecordSyncFrame<TWire> = {
      type: "patch",
      set,
      delete: deleted,
    };
    for (const listener of Array.from(this.listeners)) {
      listener(frame);
    }
  }
}

export class SyncedRecordClient<T, TWire = unknown> implements ReadonlySyncedRecordClient<T> {
  readonly items: Map<string, T> = shallowReactive(new Map<string, T>());
  private readonly codec: ResolvedValueCodec<T, TWire>;
  private readonly _synced = shallowRef(false);
  private wires = new Map<string, TWire>();

  constructor(options?: SyncedCodecOptions<T, TWire>) {
    this.codec = resolveValueCodec(options);
  }

  get synced(): boolean {
    return this._synced.value;
  }

  get(key: string): T | undefined {
    return this.items.get(key);
  }

  reset(snapshot: RecordSnapshot<TWire>): void {
    const wires = new Map(Object.entries(snapshot.entries));
    for (const key of Array.from(this.items.keys())) {
      if (!wires.has(key)) this.items.delete(key);
    }
    for (const [key, raw] of wires) {
      if (!this.items.has(key) || !isWireEqual(this.wires.get(key), raw)) {
        this.items.set(key, this.codec.deserialize(raw));
      }
    }
    this.wires = wires;
    this._synced.value = true;
  }

  receive(frame: RecordSyncFrame<TWire>): void {
    for (const key of frame.delete ?? []) {
      this.items.delete(key);
      this.wires.delete(key);
    }
    for (const [key, raw] of Object.entries(frame.set ?? {})) {
      this.items.set(key, this.codec.deserialize(raw));
      this.wires.set(key, raw);
    }
  }
}

export type StateSyncRecordEndpoint<T extends z.ZodTypeAny> = StateSyncEndpoint<
  ReadonlySyncedRecordClient<z.infer<T>>,
  SyncedRecordHost<z.infer<T>, any>,
  never,
  false
> & {
  readonly kind: "record";
  readonly value: T;
};

export function recordEndpoint<T extends z.ZodTypeAny>(value: T): StateSyncRecordEndpoint<T> {
  return {
    kind: "record",
    value,
    writable: false,
    createClient(transport, { streamPath }) {
      const syncClient = new SyncedRecordClient<z.infer<T>>();
      connectStreamEndpoint<RecordSnapshot<any>, RecordSyncFrame<any>>(
        transport,
        streamPath,
        syncClient,
      );
      return syncClient;
    },
  };
}
