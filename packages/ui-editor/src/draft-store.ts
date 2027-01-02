import type { SerializedVariant } from "@harness/variants";

export const EDITOR_DRAFTS_DB_NAME = "harness:editor-drafts";
export const EDITOR_DRAFTS_STORE_NAME = "editor_drafts";
export const DEFAULT_DRAFT_DEBOUNCE_MS = 400;
export const DEFAULT_DRAFT_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export const DEFAULT_DRAFT_MAX_ENTRY_BYTES = 4 * 1024 * 1024;

export interface EditorDraftRecord {
  readonly key: string;
  readonly path: SerializedVariant;
  readonly content: string;
  readonly savedContent: string;
  readonly savedVersion?: string;
  readonly mtimeMs: number;
  readonly updatedAt: number;
}

export interface EditorDraftStoreOptions {
  readonly dbName?: string;
  readonly debounceMs?: number;
  readonly maxTotalBytes?: number;
  readonly maxEntryBytes?: number;
  readonly indexedDB?: IDBFactory | null;
  readonly onError?: (error: unknown) => void;
}

export function estimateDraftBytes(record: EditorDraftRecord): number {
  let pathBytes = 0;
  try {
    pathBytes = JSON.stringify(record.path).length * 2;
  } catch {
    pathBytes = 256;
  }
  return (
    record.key.length * 2 +
    record.content.length * 2 +
    record.savedContent.length * 2 +
    (record.savedVersion?.length ?? 0) * 2 +
    pathBytes +
    128
  );
}

function cloneRecord(record: EditorDraftRecord): EditorDraftRecord {
  return {
    key: record.key,
    path: JSON.parse(JSON.stringify(record.path)) as SerializedVariant,
    content: record.content,
    savedContent: record.savedContent,
    ...(record.savedVersion !== undefined ? { savedVersion: record.savedVersion } : {}),
    mtimeMs: record.mtimeMs,
    updatedAt: record.updatedAt,
  };
}

export class EditorDraftStore {
  private readonly dbName: string;
  private readonly debounceMs: number;
  private readonly maxTotalBytes: number;
  private readonly maxEntryBytes: number;
  private readonly idbFactory: IDBFactory | undefined;
  private readonly onError?: (error: unknown) => void;

  private dbPromise: Promise<IDBDatabase | undefined> | undefined;
  private dbInstance: IDBDatabase | undefined;
  private unavailable = false;
  private disposed = false;

  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingWrites = new Map<string, EditorDraftRecord>();
  private readonly pendingDeletes = new Set<string>();
  private writeQueue: Promise<void> = Promise.resolve();
  private quotaIndex: Map<string, { readonly bytes: number; readonly updatedAt: number }> | undefined;

  constructor(options: EditorDraftStoreOptions = {}) {
    this.dbName = options.dbName ?? EDITOR_DRAFTS_DB_NAME;
    this.debounceMs = options.debounceMs ?? DEFAULT_DRAFT_DEBOUNCE_MS;
    this.maxTotalBytes = options.maxTotalBytes ?? DEFAULT_DRAFT_MAX_TOTAL_BYTES;
    this.maxEntryBytes = options.maxEntryBytes ?? DEFAULT_DRAFT_MAX_ENTRY_BYTES;
    this.onError = options.onError;
    this.idbFactory =
      options.indexedDB === undefined
        ? typeof globalThis !== "undefined"
          ? globalThis.indexedDB
          : undefined
        : (options.indexedDB ?? undefined);
    if (!this.idbFactory) {
      this.unavailable = true;
    }
  }

  get isAvailable(): boolean {
    return !this.unavailable && !this.disposed;
  }

  scheduleSave(record: EditorDraftRecord): void {
    if (this.disposed || this.unavailable) return;
    const snapshot = cloneRecord(record);
    this.clearTimer(snapshot.key);
    this.pendingDeletes.delete(snapshot.key);
    this.pendingWrites.set(snapshot.key, snapshot);

    if (this.debounceMs <= 0) {
      void this.flushKey(snapshot.key);
      return;
    }

    const timer = setTimeout(() => {
      this.timers.delete(snapshot.key);
      void this.flushKey(snapshot.key);
    }, this.debounceMs);
    this.timers.set(snapshot.key, timer);
  }

  async saveNow(record: EditorDraftRecord): Promise<boolean> {
    if (this.disposed || this.unavailable) return false;
    const snapshot = cloneRecord(record);
    this.clearTimer(snapshot.key);
    this.pendingDeletes.delete(snapshot.key);
    this.pendingWrites.set(snapshot.key, snapshot);
    let saved = false;
    await this.enqueue(async () => {
      if (this.pendingWrites.get(snapshot.key) !== snapshot) return;
      this.pendingWrites.delete(snapshot.key);
      saved = await this.putWithQuota(snapshot);
    });
    return saved;
  }

  async delete(key: string): Promise<void> {
    if (this.disposed) return;
    this.clearTimer(key);
    this.pendingWrites.delete(key);
    if (this.unavailable) return;
    this.pendingDeletes.add(key);
    await this.enqueue(async () => {
      if (!this.pendingDeletes.has(key)) return;
      this.pendingDeletes.delete(key);
      await this.deleteFromDb(key);
    });
  }

  async move(oldKey: string, nextRecord: EditorDraftRecord): Promise<boolean> {
    if (this.disposed || this.unavailable) return false;
    const snapshot = cloneRecord(nextRecord);
    this.clearTimer(oldKey);
    this.clearTimer(snapshot.key);
    this.pendingWrites.delete(oldKey);
    if (oldKey !== snapshot.key) this.pendingDeletes.add(oldKey);
    this.pendingDeletes.delete(snapshot.key);
    this.pendingWrites.set(snapshot.key, snapshot);

    let saved = false;
    await this.enqueue(async () => {
      if (oldKey !== snapshot.key) this.pendingDeletes.delete(oldKey);
      if (this.pendingWrites.get(snapshot.key) !== snapshot) {
        if (oldKey !== snapshot.key) await this.deleteFromDb(oldKey);
        return;
      }
      this.pendingWrites.delete(snapshot.key);
      saved = await this.putWithQuota(snapshot, oldKey !== snapshot.key ? oldKey : undefined);
    });
    return saved;
  }

  async rename(oldKey: string, newKey: string, nextPath: SerializedVariant): Promise<boolean> {
    if (this.disposed || this.unavailable) return false;
    const existing = await this.load(oldKey);
    if (!existing) return false;
    return this.move(oldKey, {
      ...existing,
      key: newKey,
      path: nextPath,
      updatedAt: Date.now(),
    });
  }

  async load(key: string): Promise<EditorDraftRecord | undefined> {
    if (this.disposed || this.unavailable) return undefined;
    if (this.pendingDeletes.has(key)) return undefined;
    const pending = this.pendingWrites.get(key);
    if (pending) return cloneRecord(pending);
    await this.writeQueue;
    if (this.disposed || this.unavailable) return undefined;
    if (this.pendingDeletes.has(key)) return undefined;
    const latestPending = this.pendingWrites.get(key);
    if (latestPending) return cloneRecord(latestPending);

    const db = await this.openDb();
    if (!db) return undefined;
    try {
      return await new Promise<EditorDraftRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(EDITOR_DRAFTS_STORE_NAME, "readonly");
        const store = tx.objectStore(EDITOR_DRAFTS_STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result as EditorDraftRecord | undefined);
        req.onerror = () => reject(req.error ?? new Error("IndexedDB get failed"));
      });
    } catch (error) {
      this.reportError(error);
      return undefined;
    }
  }

  async loadAll(): Promise<readonly EditorDraftRecord[]> {
    if (this.disposed || this.unavailable) return [];
    await this.writeQueue;
    if (this.disposed || this.unavailable) return [];
    const queueBefore = this.writeQueue;
    const db = await this.openDb();
    if (!db) return [];
    let persisted: EditorDraftRecord[] = [];
    try {
      persisted = await new Promise<EditorDraftRecord[]>((resolve, reject) => {
        const tx = db.transaction(EDITOR_DRAFTS_STORE_NAME, "readonly");
        const store = tx.objectStore(EDITOR_DRAFTS_STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result as EditorDraftRecord[] | undefined) ?? []);
        req.onerror = () => reject(req.error ?? new Error("IndexedDB getAll failed"));
      });
    } catch (error) {
      this.reportError(error);
      return [];
    }

    if (this.quotaIndex === undefined && this.writeQueue === queueBefore) {
      const index = new Map<string, { readonly bytes: number; readonly updatedAt: number }>();
      for (const item of persisted) {
        index.set(item.key, { bytes: estimateDraftBytes(item), updatedAt: item.updatedAt });
      }
      this.quotaIndex = index;
    }

    const merged = new Map<string, EditorDraftRecord>();
    for (const item of persisted) {
      if (!this.pendingDeletes.has(item.key)) {
        merged.set(item.key, item);
      }
    }
    for (const [key, record] of this.pendingWrites) {
      merged.set(key, cloneRecord(record));
    }
    return [...merged.values()];
  }

  async flush(): Promise<void> {
    if (this.disposed || this.unavailable) return;
    const keys = [...this.timers.keys(), ...this.pendingWrites.keys()];
    const uniqueKeys = [...new Set(keys)];
    for (const key of uniqueKeys) {
      this.clearTimer(key);
      const snapshot = this.pendingWrites.get(key);
      if (!snapshot) continue;
      void this.enqueue(async () => {
        if (this.pendingWrites.get(key) !== snapshot) return;
        this.pendingWrites.delete(key);
        await this.putWithQuota(snapshot);
      });
    }
    await this.writeQueue;
  }

  async clear(): Promise<void> {
    if (this.disposed) return;
    for (const key of Array.from(this.timers.keys())) this.clearTimer(key);
    this.pendingWrites.clear();
    this.pendingDeletes.clear();
    if (this.unavailable) return;
    await this.enqueue(async () => {
      const db = await this.openDb();
      if (!db) return;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(EDITOR_DRAFTS_STORE_NAME, "readwrite");
        tx.objectStore(EDITOR_DRAFTS_STORE_NAME).clear();
        tx.oncomplete = () => {
          this.quotaIndex = new Map();
          resolve();
        };
        tx.onerror = () => {
          this.quotaIndex = undefined;
          reject(tx.error ?? new Error("IndexedDB clear failed"));
        };
        tx.onabort = () => {
          this.quotaIndex = undefined;
          reject(tx.error ?? new Error("IndexedDB clear aborted"));
        };
      });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pendingWrites.clear();
    this.pendingDeletes.clear();
    this.quotaIndex = undefined;
    this.dbInstance?.close();
    this.dbInstance = undefined;
  }

  private clearTimer(key: string): void {
    const existing = this.timers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.timers.delete(key);
    }
  }

  private async flushKey(key: string): Promise<void> {
    const snapshot = this.pendingWrites.get(key);
    if (!snapshot || this.disposed || this.unavailable) return;
    await this.enqueue(async () => {
      if (this.pendingWrites.get(key) !== snapshot) return;
      this.pendingWrites.delete(key);
      await this.putWithQuota(snapshot);
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.writeQueue.then(async () => {
      if (this.disposed || this.unavailable) return;
      try {
        await task();
      } catch (error) {
        this.reportError(error);
      }
    });
    this.writeQueue = next;
    return next;
  }

  private async openDb(): Promise<IDBDatabase | undefined> {
    if (this.disposed || this.unavailable || !this.idbFactory) return undefined;
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase | undefined>((resolve) => {
        try {
          const request = this.idbFactory!.open(this.dbName, 1);
          request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(EDITOR_DRAFTS_STORE_NAME)) {
              db.createObjectStore(EDITOR_DRAFTS_STORE_NAME, { keyPath: "key" });
            }
          };
          request.onsuccess = () => {
            const db = request.result;
            if (this.disposed) {
              db.close();
              resolve(undefined);
              return;
            }
            this.dbInstance = db;
            db.onclose = () => {
              if (this.dbInstance === db) {
                this.dbInstance = undefined;
                this.dbPromise = undefined;
                this.quotaIndex = undefined;
              }
            };
            resolve(db);
          };
          request.onerror = () => {
            this.unavailable = true;
            this.reportError(request.error ?? new Error("IndexedDB open failed"));
            resolve(undefined);
          };
          request.onblocked = () => {
            this.reportError(new Error("IndexedDB open blocked"));
          };
        } catch (error) {
          this.unavailable = true;
          this.reportError(error);
          resolve(undefined);
        }
      });
    }
    return this.dbPromise;
  }

  private async ensureQuotaIndex(
    db: IDBDatabase,
  ): Promise<Map<string, { readonly bytes: number; readonly updatedAt: number }>> {
    if (this.quotaIndex !== undefined) {
      return this.quotaIndex;
    }
    const persisted = await new Promise<EditorDraftRecord[]>((resolve, reject) => {
      const tx = db.transaction(EDITOR_DRAFTS_STORE_NAME, "readonly");
      const store = tx.objectStore(EDITOR_DRAFTS_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as EditorDraftRecord[] | undefined) ?? []);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB getAll failed"));
    });
    const index = new Map<string, { readonly bytes: number; readonly updatedAt: number }>();
    for (const item of persisted) {
      index.set(item.key, { bytes: estimateDraftBytes(item), updatedAt: item.updatedAt });
    }
    this.quotaIndex = index;
    return index;
  }

  private async putWithQuota(record: EditorDraftRecord, deleteKey?: string): Promise<boolean> {
    const entryBytes = estimateDraftBytes(record);
    if (entryBytes > this.maxEntryBytes || entryBytes > this.maxTotalBytes) {
      this.reportError(
        new Error(
          `Editor draft for ${record.key} exceeds storage quota (${entryBytes} bytes)`,
        ),
      );
      if (deleteKey) await this.deleteFromDb(deleteKey);
      return false;
    }

    const db = await this.openDb();
    if (!db) return false;

    const index = await this.ensureQuotaIndex(db);
    const others: Array<readonly [string, { readonly bytes: number; readonly updatedAt: number }]> =
      [];
    let totalBytes = 0;
    for (const entry of index.entries()) {
      const [key, meta] = entry;
      if (key === record.key || key === deleteKey) continue;
      others.push(entry);
      totalBytes += meta.bytes;
    }

    const evictedKeys: string[] = [];
    if (totalBytes + entryBytes > this.maxTotalBytes && others.length > 0) {
      others.sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [key, meta] of others) {
        if (totalBytes + entryBytes <= this.maxTotalBytes) break;
        evictedKeys.push(key);
        totalBytes -= meta.bytes;
      }
    }

    return new Promise<boolean>((resolve, reject) => {
      try {
        const tx = db.transaction(EDITOR_DRAFTS_STORE_NAME, "readwrite");
        const store = tx.objectStore(EDITOR_DRAFTS_STORE_NAME);
        for (const key of evictedKeys) {
          store.delete(key);
        }
        if (deleteKey && deleteKey !== record.key) {
          store.delete(deleteKey);
        }
        store.put(record);
        tx.oncomplete = () => {
          for (const key of evictedKeys) {
            index.delete(key);
          }
          if (deleteKey && deleteKey !== record.key) {
            index.delete(deleteKey);
          }
          index.set(record.key, { bytes: entryBytes, updatedAt: record.updatedAt });
          resolve(true);
        };
        tx.onerror = () => {
          this.quotaIndex = undefined;
          reject(tx.error ?? new Error("IndexedDB put failed"));
        };
        tx.onabort = () => {
          this.quotaIndex = undefined;
          reject(tx.error ?? new Error("IndexedDB put aborted"));
        };
      } catch (error) {
        this.quotaIndex = undefined;
        reject(error);
      }
    });
  }

  private async deleteFromDb(key: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(EDITOR_DRAFTS_STORE_NAME, "readwrite");
        tx.objectStore(EDITOR_DRAFTS_STORE_NAME).delete(key);
        tx.oncomplete = () => {
          this.quotaIndex?.delete(key);
          resolve();
        };
        tx.onerror = () => {
          this.quotaIndex = undefined;
          reject(tx.error ?? new Error("IndexedDB delete failed"));
        };
        tx.onabort = () => {
          this.quotaIndex = undefined;
          reject(tx.error ?? new Error("IndexedDB delete aborted"));
        };
      } catch (error) {
        this.quotaIndex = undefined;
        reject(error);
      }
    });
  }

  private reportError(error: unknown): void {
    this.onError?.(error);
  }
}
