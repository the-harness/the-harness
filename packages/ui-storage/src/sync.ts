import type { InstantiationService } from "@harness/di";
import type { StorageLike } from "@vueuse/core";
import { onScopeDispose, ref, watch, type Ref } from "vue";
import type { z } from "zod";
import type { UiStorageService } from "./storage.ts";

export function discardPendingStorage(value: Ref<unknown>): void {
  (value as Ref<unknown> & { discardPendingStorage?: () => void }).discardPendingStorage?.();
}

export interface StorageSyncContext<TValue> {
  readonly key: string;
  readonly schema: z.ZodType<TValue>;
  readonly defaultValue: () => TValue;
  readonly storage: UiStorageService;
  readonly instantiation: InstantiationService;
  readonly onError?: (error: unknown) => void;
}

export interface WebStorageSyncOptions {
  readonly writeDelayMs?: number;
}

/** Extensible interface: implement custom storage or synchronization strategies. */
export abstract class StorageSync {
  abstract connect<TValue>(context: StorageSyncContext<TValue>): Ref<TValue>;
  delete?(key: string, storage: UiStorageService): void;
  clearScope?(prefix: string, storage: UiStorageService): void;
}

export class EphemeralSync extends StorageSync {
  override connect<TValue>(context: StorageSyncContext<TValue>): Ref<TValue> {
    return ref(context.defaultValue()) as Ref<TValue>;
  }
}

export function removeKeysByPrefix(storage: StorageLike, prefix: string): void {
  const webStorage = storage as StorageLike & {
    readonly length?: number;
    key?(index: number): string | null;
  };
  if (typeof webStorage.length !== "number" || typeof webStorage.key !== "function") {
    return;
  }
  const keys: string[] = [];
  for (let i = 0; i < webStorage.length; i++) {
    const key = webStorage.key(i);
    if (key !== null && key.startsWith(prefix)) {
      keys.push(key);
    }
  }
  for (const key of keys) {
    storage.removeItem(key);
  }
}

function safeCloneJson<T>(value: T): T {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? value : (JSON.parse(serialized) as T);
}

abstract class WebStorageSync extends StorageSync {
  protected readonly writeDelayMs: number;

  constructor(options: WebStorageSyncOptions = {}) {
    super();
    this.writeDelayMs = options.writeDelayMs ?? 0;
  }

  protected abstract resolveTarget(storage: UiStorageService): StorageLike;
  protected abstract get listenToStorageChanges(): boolean;

  override connect<TValue>(context: StorageSyncContext<TValue>): Ref<TValue> {
    const target = this.resolveTarget(context.storage);
    const read = (): TValue => {
      const raw = target.getItem(context.key);
      if (raw !== null) {
        try {
          const parsed = context.schema.safeParse(JSON.parse(raw));
          if (parsed.success) return parsed.data;
        } catch {
          // Invalid stored JSON uses the declared defaults.
        }
      }
      return context.defaultValue();
    };
    const buffered = ref(read()) as Ref<TValue>;
    let discarded = false;
    Object.assign(buffered, { discardPendingStorage: () => { discarded = true; } });
    let lastJson = JSON.stringify(buffered.value);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const flush = () => {
      cancelTimer();
      if (discarded) return;
      try {
        const nextJson = JSON.stringify(buffered.value);
        if (nextJson === lastJson) return;
        target.setItem(context.key, nextJson);
        lastJson = nextJson;
      } catch (error) {
        context.onError?.(error);
      }
    };
    watch(buffered, () => {
      cancelTimer();
      if (this.writeDelayMs <= 0) flush();
      else timer = setTimeout(flush, this.writeDelayMs);
    }, { deep: true, flush: "sync" });

    if (typeof window !== "undefined") {
      const refresh = (event: StorageEvent) => {
        if (event.storageArea !== target || (event.key !== null && event.key !== context.key)) return;
        try {
          const next = read();
          cancelTimer();
          lastJson = JSON.stringify(next);
          buffered.value = safeCloneJson(next);
          cancelTimer();
        } catch (error) {
          context.onError?.(error);
        }
      };
      window.addEventListener("pagehide", flush);
      if (this.listenToStorageChanges) window.addEventListener("storage", refresh);
      onScopeDispose(() => {
        window.removeEventListener("pagehide", flush);
        window.removeEventListener("storage", refresh);
      });
    }
    onScopeDispose(flush);
    return buffered;
  }

  override delete(key: string, storage: UiStorageService): void {
    this.resolveTarget(storage).removeItem(key);
  }

  override clearScope(prefix: string, storage: UiStorageService): void {
    removeKeysByPrefix(this.resolveTarget(storage), prefix);
  }
}

export class TabSync extends WebStorageSync {
  protected override resolveTarget(storage: UiStorageService): StorageLike {
    return storage.sessionStorage;
  }

  protected override get listenToStorageChanges(): boolean {
    return false;
  }
}

export class LocalSync extends WebStorageSync {
  protected override resolveTarget(storage: UiStorageService): StorageLike {
    return storage.localStorage;
  }

  protected override get listenToStorageChanges(): boolean {
    return false;
  }
}

export class CrossTabSync extends WebStorageSync {
  protected override resolveTarget(storage: UiStorageService): StorageLike {
    return storage.localStorage;
  }

  protected override get listenToStorageChanges(): boolean {
    return true;
  }
}

export class TabWithSeedSync extends StorageSync {
  override connect<TValue>(context: StorageSyncContext<TValue>): Ref<TValue> {
    const tabStorage = context.storage.sessionStorage;
    const seedStorage = context.storage.localStorage;
    const parseRaw = (raw: string | null): TValue | undefined => {
      if (raw === null) return undefined;
      try {
        const parsed = context.schema.safeParse(JSON.parse(raw));
        if (parsed.success) return parsed.data;
      } catch {
        // Ignore malformed storage data.
      }
      return undefined;
    };
    const fromTab = parseRaw(tabStorage.getItem(context.key));
    const initial = fromTab ?? parseRaw(seedStorage.getItem(context.key)) ?? context.defaultValue();
    if (fromTab === undefined) {
      try {
        tabStorage.setItem(context.key, JSON.stringify(initial));
      } catch (error) {
        context.onError?.(error);
      }
    }
    const buffered = ref(initial) as Ref<TValue>;
    let discarded = false;
    Object.assign(buffered, { discardPendingStorage: () => { discarded = true; } });
    let lastJson = JSON.stringify(buffered.value);
    const flush = () => {
      if (discarded) return;
      try {
        const nextJson = JSON.stringify(buffered.value);
        if (nextJson === lastJson) return;
        tabStorage.setItem(context.key, nextJson);
        seedStorage.setItem(context.key, nextJson);
        lastJson = nextJson;
      } catch (error) {
        context.onError?.(error);
      }
    };
    watch(buffered, flush, { deep: true, flush: "sync" });

    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", flush);
      onScopeDispose(() => {
        window.removeEventListener("pagehide", flush);
      });
    }
    onScopeDispose(flush);
    return buffered;
  }

  override delete(key: string, storage: UiStorageService): void {
    storage.sessionStorage.removeItem(key);
    storage.localStorage.removeItem(key);
  }

  override clearScope(prefix: string, storage: UiStorageService): void {
    removeKeysByPrefix(storage.sessionStorage, prefix);
    removeKeysByPrefix(storage.localStorage, prefix);
  }
}
