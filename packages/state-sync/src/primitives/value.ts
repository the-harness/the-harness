import {
  isRef,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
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
  readonly #source: Ref<T> | ComputedRef<T>;
  readonly #writable: boolean;
  readonly #codec: ResolvedValueCodec<T, TWire>;
  readonly #scope = assertActiveScope("SyncedValueHost");
  readonly #listeners = new Set<ValueSyncListener<TWire>>();
  #published: TWire;

  constructor(initial: T | Ref<T> | ComputedRef<T>, options?: SyncedCodecOptions<T, TWire>) {
    this.#codec = resolveValueCodec(options);
    this.#writable = !isRef(initial);
    this.#source = this.#writable ? shallowRef(initial as T) : (initial as Ref<T> | ComputedRef<T>);
    this.#published = this.#codec.serialize(this.#source.value);

    watchPublish(
      () => void this.#source.value,
      () => {
        const next = this.#codec.serialize(this.#source.value);
        if (isWireEqual(this.#published, next)) return;
        this.#published = next;
        for (const listener of Array.from(this.#listeners)) {
          listener({ type: "value", value: next });
        }
      },
    );

    onScopeDispose(() => this.#listeners.clear());
  }

  get value(): T {
    return this.#source.value;
  }

  set value(next: T) {
    if (!this.#writable) {
      throw new Error("Cannot set value on a SyncedValueHost bound to an external Ref");
    }
    (this.#source as Ref<T>).value = next;
  }

  snapshot(): ValueSnapshot<TWire> {
    return { value: this.#published };
  }

  subscribe(listener: ValueSyncListener<TWire>): () => void {
    if (!this.#scope.active) return () => {};
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}

export class SyncedValueClient<T, TWire = unknown> implements ReadonlySyncedValueClient<T> {
  readonly #value = shallowRef<T | undefined>(undefined);
  readonly #synced = shallowRef(false);
  readonly #codec: ResolvedValueCodec<T, TWire>;

  constructor(options?: SyncedCodecOptions<T, TWire>) {
    this.#codec = resolveValueCodec(options);
  }

  get value(): T | undefined {
    return this.#value.value;
  }

  get synced(): boolean {
    return this.#synced.value;
  }

  reset(snapshot: ValueSnapshot<TWire>): void {
    this.#value.value = this.#codec.deserialize(snapshot.value);
    this.#synced.value = true;
  }

  receive(frame: ValueSyncFrame<TWire>): void {
    this.#value.value = this.#codec.deserialize(frame.value);
  }
}

export type StateSyncValueEndpoint<T extends z.ZodTypeAny> = StateSyncEndpoint<
  ReadonlySyncedValueClient<z.infer<T>>,
  SyncedValueHost<z.infer<T>, any>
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
