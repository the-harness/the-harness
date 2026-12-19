import { describe, expect, it, vi } from "vite-plus/test";
import {
  EditorDraftStore,
  estimateDraftBytes,
  type EditorDraftRecord,
} from "../../packages/ui-editor/src/draft-store.ts";

function createFakeIndexedDB(options?: {
  failOpen?: boolean;
  onGetAll?: () => void;
  shouldFailPut?: () => boolean;
}): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();

  function schedule(fn: () => void) {
    queueMicrotask(fn);
  }

  return {
    open(name: string) {
      const req: Record<string, any> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };
      schedule(() => {
        if (options?.failOpen) {
          req.error = new Error("IndexedDB unavailable");
          req.onerror?.({ target: req });
          return;
        }
        let stores = databases.get(name);
        const needsUpgrade = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db: Record<string, any> = {
          onclose: null,
          objectStoreNames: {
            contains: (storeName: string) => stores!.has(storeName),
          },
          createObjectStore: (storeName: string) => {
            if (!stores!.has(storeName)) stores!.set(storeName, new Map());
            return {};
          },
          close: () => {
            db.onclose?.();
          },
          transaction: (storeName: string) => {
            const data = stores!.get(storeName);
            if (!data) throw new Error(`Missing object store: ${storeName}`);
            let pendingOps = 0;
            let completed = false;
            const tx: Record<string, any> = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => ({
                get: (key: string) => {
                  pendingOps++;
                  const opReq: Record<string, any> = { result: undefined, error: null, onsuccess: null, onerror: null };
                  schedule(() => {
                    const value = data.get(key);
                    opReq.result = value === undefined ? undefined : structuredClone(value);
                    opReq.onsuccess?.({ target: opReq });
                    pendingOps--;
                    if (pendingOps === 0 && !completed) {
                      completed = true;
                      tx.oncomplete?.({ target: tx });
                    }
                  });
                  return opReq;
                },
                getAll: () => {
                  options?.onGetAll?.();
                  pendingOps++;
                  const opReq: Record<string, any> = { result: undefined, error: null, onsuccess: null, onerror: null };
                  schedule(() => {
                    opReq.result = [...data.values()].map((item) => structuredClone(item));
                    opReq.onsuccess?.({ target: opReq });
                    pendingOps--;
                    if (pendingOps === 0 && !completed) {
                      completed = true;
                      tx.oncomplete?.({ target: tx });
                    }
                  });
                  return opReq;
                },
                put: (value: { key: string }) => {
                  pendingOps++;
                  const fail = options?.shouldFailPut?.() ?? false;
                  if (!fail) {
                    data.set(value.key, structuredClone(value));
                  }
                  const opReq: Record<string, any> = { result: value.key, error: null, onsuccess: null, onerror: null };
                  schedule(() => {
                    if (fail) {
                      const err = new Error("Simulated IndexedDB put failure");
                      opReq.error = err;
                      tx.error = err;
                      opReq.onerror?.({ target: opReq });
                      if (!completed) {
                        completed = true;
                        tx.onerror?.({ target: tx });
                      }
                      return;
                    }
                    opReq.onsuccess?.({ target: opReq });
                    pendingOps--;
                    if (pendingOps === 0 && !completed) {
                      completed = true;
                      tx.oncomplete?.({ target: tx });
                    }
                  });
                  return opReq;
                },
                delete: (key: string) => {
                  pendingOps++;
                  data.delete(key);
                  const opReq: Record<string, any> = { result: undefined, error: null, onsuccess: null, onerror: null };
                  schedule(() => {
                    opReq.onsuccess?.({ target: opReq });
                    pendingOps--;
                    if (pendingOps === 0 && !completed) {
                      completed = true;
                      tx.oncomplete?.({ target: tx });
                    }
                  });
                  return opReq;
                },
                clear: () => {
                  pendingOps++;
                  data.clear();
                  const opReq: Record<string, any> = { result: undefined, error: null, onsuccess: null, onerror: null };
                  schedule(() => {
                    opReq.onsuccess?.({ target: opReq });
                    pendingOps--;
                    if (pendingOps === 0 && !completed) {
                      completed = true;
                      tx.oncomplete?.({ target: tx });
                    }
                  });
                  return opReq;
                },
              }),
            };
            return tx;
          },
        };
        req.result = db;
        if (needsUpgrade) {
          req.onupgradeneeded?.({ target: req });
        }
        req.onsuccess?.({ target: req });
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

function makeRecord(overrides: Partial<EditorDraftRecord> & { key: string }): EditorDraftRecord {
  return {
    key: overrides.key,
    path: overrides.path ?? { $variants: ["core:fs:os"], harnessId: "h_1", path: `/repo/${overrides.key}` },
    content: overrides.content ?? "draft content",
    savedContent: overrides.savedContent ?? "saved content",
    savedVersion: overrides.savedVersion ?? "v1",
    mtimeMs: overrides.mtimeMs ?? 1000,
    updatedAt: overrides.updatedAt ?? 1000,
  };
}

describe("EditorDraftStore", () => {
  it("debounces rapid scheduleSave writes, serves latest pending state on load, and persists on flush", async () => {
    const idb = createFakeIndexedDB();
    const store = new EditorDraftStore({ indexedDB: idb, debounceMs: 5000 });

    store.scheduleSave(makeRecord({ key: "a.ts", content: "v1" }));
    store.scheduleSave(makeRecord({ key: "a.ts", content: "v2" }));

    // Pending write is immediately visible to load() even before debounce fires
    expect((await store.load("a.ts"))?.content).toBe("v2");

    await store.flush();
    store.dispose();

    // Fresh store instance reading same IndexedDB sees persisted draft
    const reopened = new EditorDraftStore({ indexedDB: idb, debounceMs: 50 });
    const loaded = await reopened.load("a.ts");
    expect(loaded?.content).toBe("v2");
    expect(loaded?.savedVersion).toBe("v1");
    reopened.dispose();
  });

  it("cancels pending writes when deleted and moves drafts atomically on rename", async () => {
    const idb = createFakeIndexedDB();
    const store = new EditorDraftStore({ indexedDB: idb, debounceMs: 5000 });

    store.scheduleSave(makeRecord({ key: "cancel.ts", content: "pending" }));
    await store.delete("cancel.ts");
    await store.flush();
    expect(await store.load("cancel.ts")).toBeUndefined();

    await store.saveNow(makeRecord({ key: "old.ts", content: "edited", savedContent: "orig" }));
    const nextPath = { $variants: ["core:fs:os"], harnessId: "h_1", path: "/repo/new.ts" };
    await store.rename("old.ts", "new.ts", nextPath);

    expect(await store.load("old.ts")).toBeUndefined();
    const moved = await store.load("new.ts");
    expect(moved?.content).toBe("edited");
    expect(moved?.path).toEqual(nextPath);

    store.dispose();
  });

  it("enforces total quota by evicting oldest drafts and rejects single oversized entries", async () => {
    const idb = createFakeIndexedDB();
    const errors: unknown[] = [];
    const rec1 = makeRecord({ key: "one", content: "a".repeat(50), updatedAt: 100 });
    const rec2 = makeRecord({ key: "two", content: "b".repeat(50), updatedAt: 200 });
    const rec3 = makeRecord({ key: "three", content: "c".repeat(50), updatedAt: 300 });
    const singleBytes = estimateDraftBytes(rec1);

    const store = new EditorDraftStore({
      indexedDB: idb,
      debounceMs: 0,
      maxTotalBytes: singleBytes * 2 + 64,
      maxEntryBytes: singleBytes + 64,
      onError: (err) => errors.push(err),
    });

    expect(await store.saveNow(rec1)).toBe(true);
    expect(await store.saveNow(rec2)).toBe(true);
    expect(await store.saveNow(rec3)).toBe(true);

    // Oldest (one) should have been evicted to stay within maxTotalBytes
    expect(await store.load("one")).toBeUndefined();
    expect((await store.load("two"))?.content).toBe(rec2.content);
    expect((await store.load("three"))?.content).toBe(rec3.content);

    // Oversized single entry is rejected without evicting existing entries
    const huge = makeRecord({ key: "huge", content: "x".repeat(500), updatedAt: 400 });
    expect(await store.saveNow(huge)).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
    expect(await store.load("huge")).toBeUndefined();
    expect((await store.load("two"))?.content).toBe(rec2.content);
    expect((await store.load("three"))?.content).toBe(rec3.content);

    store.dispose();
  });

  it("degrades gracefully to a safe no-op when IndexedDB is missing or open fails", async () => {
    const noopStore = new EditorDraftStore({ indexedDB: null });
    expect(noopStore.isAvailable).toBe(false);
    noopStore.scheduleSave(makeRecord({ key: "x.ts" }));
    expect(await noopStore.saveNow(makeRecord({ key: "x.ts" }))).toBe(false);
    expect(await noopStore.load("x.ts")).toBeUndefined();
    expect(await noopStore.loadAll()).toEqual([]);
    await noopStore.delete("x.ts");
    await noopStore.flush();
    noopStore.dispose();

    const onError = vi.fn();
    const brokenStore = new EditorDraftStore({
      indexedDB: createFakeIndexedDB({ failOpen: true }),
      debounceMs: 0,
      onError,
    });
    expect(await brokenStore.saveNow(makeRecord({ key: "y.ts" }))).toBe(false);
    expect(brokenStore.isAvailable).toBe(false);
    expect(onError).toHaveBeenCalled();
    expect(await brokenStore.load("y.ts")).toBeUndefined();
    brokenStore.dispose();
  });

  it("hydrates quota index once and avoids store.getAll() on steady-state saves while preserving LRU eviction and error resync", async () => {
    let getAllCount = 0;
    let failPut = false;
    const errors: unknown[] = [];
    const idb = createFakeIndexedDB({
      onGetAll: () => {
        getAllCount += 1;
      },
      shouldFailPut: () => failPut,
    });

    const rec1 = makeRecord({ key: "one", content: "a".repeat(50), updatedAt: 100 });
    const rec2 = makeRecord({ key: "two", content: "b".repeat(50), updatedAt: 200 });
    const rec3 = makeRecord({ key: "three", content: "c".repeat(50), updatedAt: 300 });
    const rec4 = makeRecord({ key: "four", content: "d".repeat(50), updatedAt: 400 });
    const singleBytes = estimateDraftBytes(rec1);

    const store = new EditorDraftStore({
      indexedDB: idb,
      debounceMs: 0,
      maxTotalBytes: singleBytes * 2 + 64,
      maxEntryBytes: singleBytes + 64,
      onError: (err) => errors.push(err),
    });

    expect(await store.saveNow(rec1)).toBe(true);
    expect(getAllCount).toBe(1);

    expect(await store.saveNow(rec2)).toBe(true);
    expect(await store.saveNow(rec3)).toBe(true);
    expect(await store.saveNow(rec4)).toBe(true);
    expect(getAllCount).toBe(1);

    // LRU eviction still kept only the two newest drafts
    expect(await store.load("one")).toBeUndefined();
    expect(await store.load("two")).toBeUndefined();
    expect((await store.load("three"))?.content).toBe(rec3.content);
    expect((await store.load("four"))?.content).toBe(rec4.content);

    // A failed transaction invalidates the in-memory quota index so the next save resyncs via getAll()
    failPut = true;
    expect(await store.saveNow(makeRecord({ key: "five", content: "e".repeat(50), updatedAt: 500 }))).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
    failPut = false;
    expect(await store.saveNow(makeRecord({ key: "five", content: "e".repeat(50), updatedAt: 500 }))).toBe(true);
    expect(getAllCount).toBe(2);
    expect(await store.load("three")).toBeUndefined();
    expect((await store.load("four"))?.content).toBe(rec4.content);
    expect((await store.load("five"))?.content).toBe("e".repeat(50));

    // Fresh store instance hydrated via loadAll() needs 0 additional getAll() calls on subsequent saves
    store.dispose();
    const reopened = new EditorDraftStore({
      indexedDB: idb,
      debounceMs: 0,
      maxTotalBytes: singleBytes * 2 + 64,
      maxEntryBytes: singleBytes + 64,
    });
    const all = await reopened.loadAll();
    expect(all.map((r) => r.key).sort()).toEqual(["five", "four"]);
    expect(getAllCount).toBe(3);

    expect(await reopened.saveNow(makeRecord({ key: "six", content: "f".repeat(50), updatedAt: 600 }))).toBe(true);
    expect(getAllCount).toBe(3);
    expect(await reopened.load("four")).toBeUndefined();
    expect((await reopened.load("five"))?.content).toBe("e".repeat(50));
    expect((await reopened.load("six"))?.content).toBe("f".repeat(50));

    reopened.dispose();
  });
});
