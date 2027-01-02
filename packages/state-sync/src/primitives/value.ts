import {
  effectScope,
  isRef,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
  type EffectScope,
  type Ref,
} from "reactivity";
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

export interface ValueSnapshot<TWire = unknown> {
  readonly value: TWire;
}

export interface ValueSyncFrame<TWire = unknown> {
  readonly type: "value";
  readonly value: TWire;
}

export type ValueSyncListener<TWire = unknown> = (frame: ValueSyncFrame<TWire>) => void;

export interface ReadonlySyncedValueClient<T> {
  readonly value: T | undefined;
  readonly synced: boolean;
}

export class SyncedValueHost<T, TWire = unknown> {
  private readonly source: Ref<T> | ComputedRef<T>;
  private readonly writable: boolean;
  private readonly codec: ResolvedValueCodec<T, TWire>;
  private readonly scope = assertActiveScope("SyncedValueHost");
  private readonly listeners = new Set<ValueSyncListener<TWire>>();
  private watchScope?: EffectScope;
  private published: TWire | undefined;
  private hasPublished = false;

  constructor(initial: T | Ref<T> | ComputedRef<T>, options?: SyncedCodecOptions<T, TWire>) {
    this.codec = resolveValueCodec(options);
    this.writable = !isRef(initial);
    this.source = this.writable ? shallowRef(initial as T) : (initial as Ref<T> | ComputedRef<T>);

    onScopeDispose(() => {
      this.watchScope?.stop();
      this.watchScope = undefined;
      this.listeners.clear();
    });
  }

  get value(): T {
    return this.source.value;
  }

  set value(next: T) {
    if (!this.writable) {
      throw new Error("Cannot set value on a SyncedValueHost bound to an external Ref");
    }
    (this.source as Ref<T>).value = next;
  }

  snapshot(): ValueSnapshot<TWire> {
    if (this.hasPublished && this.watchScope) {
      return { value: this.published as TWire };
    }
    const serialized = this.codec.serialize(this.source.value);
    if (this.watchScope) {
      this.published = serialized;
      this.hasPublished = true;
    }
    return { value: serialized };
  }

  subscribe(listener: ValueSyncListener<TWire>): () => void {
    if (!this.scope.active) return () => {};
    const wasEmpty = this.listeners.size === 0;
    this.listeners.add(listener);
    if (wasEmpty) this.startWatching();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.watchScope?.stop();
        this.watchScope = undefined;
        this.hasPublished = false;
        this.published = undefined;
      }
    };
  }

  private startWatching(): void {
    if (this.watchScope || !this.scope.active) return;
    this.published = this.codec.serialize(this.source.value);
    this.hasPublished = true;
    const watchScope = effectScope(true);
    this.watchScope = watchScope;
    watchScope.run(() => {
      watchPublish(
        () => void this.source.value,
        () => {
          const next = this.codec.serialize(this.source.value);
          if (this.hasPublished && isWireEqual(this.published, next)) return;
          this.published = next;
          this.hasPublished = true;
          for (const listener of Array.from(this.listeners)) {
            listener({ type: "value", value: next });
          }
        },
      );
    });
  }
}

export class SyncedValueClient<T, TWire = unknown> implements ReadonlySyncedValueClient<T> {
  private readonly _value = shallowRef<T | undefined>(undefined);
  private readonly _synced = shallowRef(false);
  private readonly codec: ResolvedValueCodec<T, TWire>;

  constructor(options?: SyncedCodecOptions<T, TWire>) {
    this.codec = resolveValueCodec(options);
  }

  get value(): T | undefined {
    return this._value.value;
  }

  get synced(): boolean {
    return this._synced.value;
  }

  reset(snapshot: ValueSnapshot<TWire>): void {
    this._value.value = this.codec.deserialize(snapshot.value);
    this._synced.value = true;
  }

  receive(frame: ValueSyncFrame<TWire>): void {
    this._value.value = this.codec.deserialize(frame.value);
  }
}

export type StateSyncValueEndpoint<T extends z.ZodTypeAny> = StateSyncEndpoint<
  ReadonlySyncedValueClient<z.infer<T>>,
  SyncedValueHost<z.infer<T>, any>,
  never,
  false
> & {
  readonly kind: "value";
  readonly schema: T;
};

export function valueEndpoint<T extends z.ZodTypeAny>(schema: T): StateSyncValueEndpoint<T> {
  return {
    kind: "value",
    schema,
    writable: false,
    createClient(transport, { streamPath }) {
      const syncClient = new SyncedValueClient<z.infer<T>>();
      connectStreamEndpoint<ValueSnapshot<any>, ValueSyncFrame<any>>(
        transport,
        streamPath,
        syncClient,
      );
      return syncClient;
    },
  };
}
