import { inject, InstantiationService } from "@harness/di";
import type { StorageLike } from "@vueuse/core";
import { computed, effectScope, onScopeDispose, reactive, type EffectScope, type Ref } from "vue";
import { z } from "zod";
import { discardPendingStorage, LocalSync, removeKeysByPrefix, type StorageSync } from "./sync.ts";

export type StorageFields = Record<string, z.ZodType>;

export type StorageState<TFields extends StorageFields> = {
  -readonly [K in keyof TFields]: z.output<TFields[K]>;
};

export interface UiStorageServiceOptions {
  readonly prefix?: string;
  readonly localStorage?: StorageLike;
  readonly sessionStorage?: StorageLike;
  readonly onError?: (error: unknown) => void;
}

interface EntryRecord {
  readonly state: StorageState<StorageFields>;
  readonly ref: Ref<Record<string, unknown>>;
  readonly sync: StorageSync;
  readonly key: string;
  readonly scope: EffectScope;
  retired: boolean;
}

interface SharedStorageRuntime {
  readonly instantiation: InstantiationService;
  readonly localStorage: StorageLike;
  readonly sessionStorage: StorageLike;
  readonly onError?: (error: unknown) => void;
  readonly buckets: Map<string, Map<string, EntryRecord>>;
  readonly syncs: Set<StorageSync>;
  readonly opening: Set<string>;
}

const NAMESPACE_PATTERN = /^[^:]+:[^:]+(:[^:]+)*$/;

function assertValidNamespace(namespace: string): void {
  if (!NAMESPACE_PATTERN.test(namespace)) {
    throw new Error(`Storage namespace "${namespace}" must be scoped as "<author>:<package>"`);
  }
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

export class UiStorageService {
  readonly prefix: string;
  readonly localStorage: StorageLike;
  readonly sessionStorage: StorageLike;

  private readonly runtime: SharedStorageRuntime;

  constructor(options: UiStorageServiceOptions = {}, sharedRuntime?: SharedStorageRuntime) {
    this.prefix = options.prefix ?? "harness";
    if (sharedRuntime !== undefined) {
      this.runtime = sharedRuntime;
      this.localStorage = sharedRuntime.localStorage;
      this.sessionStorage = sharedRuntime.sessionStorage;
      return;
    }

    this.localStorage =
      options.localStorage ??
      (typeof window !== "undefined" ? window.localStorage : createMemoryStorage());
    this.sessionStorage =
      options.sessionStorage ??
      (typeof window !== "undefined" ? window.sessionStorage : createMemoryStorage());

    const runtime: SharedStorageRuntime = {
      instantiation: inject(InstantiationService),
      localStorage: this.localStorage,
      sessionStorage: this.sessionStorage,
      onError: options.onError,
      buckets: new Map(),
      syncs: new Set(),
      opening: new Set(),
    };
    this.runtime = runtime;

    onScopeDispose(() => {
      for (const bucket of runtime.buckets.values()) {
        for (const entry of bucket.values()) {
          entry.scope.stop();
        }
        bucket.clear();
      }
      runtime.buckets.clear();
      runtime.syncs.clear();
    });
  }

  scope(...segments: string[]): UiStorageService {
    const clean = segments.filter(Boolean).join(":");
    const nextPrefix = clean ? `${this.prefix}:${clean}` : this.prefix;
    return new UiStorageService({ prefix: nextPrefix }, this.runtime);
  }

  use<TFields extends StorageFields>(
    namespace: string,
    fields: TFields,
    sync: StorageSync = new LocalSync(),
  ): StorageState<TFields> {
    assertValidNamespace(namespace);
    const bucket = this.getBucket();
    const key = `${this.prefix}:${namespace}`;
    const existing = [...this.runtime.buckets.values()]
      .flatMap((bucket) => [...bucket.values()])
      .find((entry) => entry.key === key);
    if (existing !== undefined) {
      return existing.state as StorageState<TFields>;
    }

    const schema = z.object(fields);
    const defaultValue = (): Record<string, unknown> => {
      const parsed = schema.safeParse({});
      if (!parsed.success) {
        throw new Error(`Storage state "${namespace}" must declare Zod .default() for all fields`);
      }
      return parsed.data as Record<string, unknown>;
    };
    defaultValue();

    if (this.runtime.opening.has(key)) throw new Error(`Storage state "${key}" is already opening`);
    this.runtime.opening.add(key);

    const entryScope = effectScope(true);
    let valueRef: Ref<Record<string, unknown>>;
    try {
      valueRef = entryScope.run(() =>
        sync.connect<Record<string, unknown>>({
          key,
          schema: schema as unknown as z.ZodType<Record<string, unknown>>,
          defaultValue,
          storage: this,
          instantiation: this.runtime.instantiation,
          onError: this.runtime.onError,
        }),
      )!;
      if (!this.runtime.opening.has(key)) {
        discardPendingStorage(valueRef);
        throw new Error(`Storage state "${key}" was retired while opening`);
      }
    } catch (error) {
      entryScope.stop();
      throw error;
    } finally {
      this.runtime.opening.delete(key);
    }
    this.runtime.syncs.add(sync);
    let retired = false;
    entryScope.run(() => onScopeDispose(() => { retired = true; }));

    const props: Record<string, Ref<unknown>> = {};
    for (const fieldName of Object.keys(fields)) {
      props[fieldName] = computed({
        get: () => valueRef.value[fieldName],
        set: (next) => {
          if (!retired) valueRef.value = { ...valueRef.value, [fieldName]: next };
        },
      });
    }
    const state = reactive(props) as StorageState<TFields>;

    bucket.set(namespace, {
      state,
      ref: valueRef,
      sync,
      key,
      scope: entryScope,
      get retired() { return retired; },
      set retired(value) { retired = value; },
    });

    return state;
  }

  delete(namespace: string): void {
    this.runtime.opening.delete(`${this.prefix}:${namespace}`);
    const key = `${this.prefix}:${namespace}`;
    const bucket = [...this.runtime.buckets.values()].find((bucket) =>
      [...bucket.values()].some((entry) => entry.key === key),
    );
    const stored = bucket && [...bucket].find(([, entry]) => entry.key === key);
    const entry = stored?.[1];
    if (entry !== undefined) {
      entry.retired = true;
      discardPendingStorage(entry.ref);
      entry.scope.stop();
      entry.sync.delete?.(entry.key, this);
      bucket?.delete(stored![0]);
      return;
    }
    this.localStorage.removeItem(key);
    this.sessionStorage.removeItem(key);
  }

  clear(): void {
    const prefix = `${this.prefix}:`;
    for (const key of this.runtime.opening) {
      if (key.startsWith(prefix)) this.runtime.opening.delete(key);
    }
    const entries: EntryRecord[] = [];
    for (const [bucketPrefix, bucket] of this.runtime.buckets) {
      for (const [namespace, entry] of bucket) {
        if (!entry.key.startsWith(prefix)) continue;
        entry.retired = true;
        discardPendingStorage(entry.ref);
        entry.scope.stop();
        entries.push(entry);
        bucket.delete(namespace);
      }
      if (bucket.size === 0) this.runtime.buckets.delete(bucketPrefix);
    }
    for (const sync of this.runtime.syncs) sync.clearScope?.(prefix, this);
    for (const entry of entries) entry.sync.delete?.(entry.key, this);
    removeKeysByPrefix(this.localStorage, prefix);
    removeKeysByPrefix(this.sessionStorage, prefix);
  }

  private getBucket(): Map<string, EntryRecord> {
    let bucket = this.runtime.buckets.get(this.prefix);
    if (bucket === undefined) {
      bucket = new Map();
      this.runtime.buckets.set(this.prefix, bucket);
    }
    return bucket;
  }
}
