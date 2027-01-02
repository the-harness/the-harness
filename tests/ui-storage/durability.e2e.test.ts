import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let di: typeof import("../../packages/di/src/index.ts");
let storageModule: typeof import("../../packages/ui-storage/src/index.ts");
let vue: typeof import("vue");
let z: typeof import("zod").z;
beforeAll(async () => {
  harness = await createHarnessModules({ aliases: [{ find: /^vue$/, replacement: import.meta.resolve("vue/dist/vue.runtime.esm-bundler.js").replace("file://", "") }] });
  [di, storageModule, vue, { z }] = await Promise.all([
    harness.load<typeof di>("/packages/di/src/index.ts"),
    harness.load<typeof storageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<typeof vue>("vue"),
    harness.load<typeof import("zod")>("zod"),
  ]);
});
afterAll(async () => { await harness.close(); });

async function open() {
  const data = new Map<string, string>();
  let fail = false;
  const target = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { if (fail) throw new Error("offline"); data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  const scope = di.createRootScope();
  const effects = vue.effectScope();
  effects.run(() => scope.provide(di.createDescriptor(storageModule.UiStorageService, { localStorage: target, sessionStorage: target, onError: () => {} })));
  await scope.ready();
  const storage = effects.run(() => scope.get(storageModule.UiStorageService))!;
  const use = (service = storage, sync: import("../../packages/ui-storage/src/index.ts").StorageSync = new storageModule.LocalSync({ writeDelayMs: 10000 })) =>
    effects.run(() => scope.run(() => service.use("test:state", { count: z.number().default(0) }, sync)))!;
  return { data, target, scope: { dispose: () => { effects.stop(); scope.dispose(); } }, storage, use, setFail: (value: boolean) => { fail = value; } };
}

test("UI storage disposal saves synchronous edits and retries failed writes", async () => {
  const first = await open();
  first.use().count = 7;
  first.scope.dispose();
  expect(first.data.get("harness:test:state")).toBe('{"count":7}');
  const second = await open();
  const state = second.use(second.storage, new storageModule.LocalSync());
  second.setFail(true);
  state.count = 9;
  second.setFail(false);
  second.scope.dispose();
  expect(second.data.get("harness:test:state")).toBe('{"count":9}');
});

test("UI storage deletion and ancestor clear discard pending edits and retire descendants", async () => {
  const fixture = await open();
  const old = fixture.use();
  old.count = 8;
  fixture.storage.delete("test:state");
  const replacement = fixture.use();
  replacement.count = 4;
  old.count = 99;
  const child = fixture.storage.scope("child");
  const childState = fixture.use(child);
  childState.count = 12;
  fixture.storage.clear();
  childState.count = 13;
  fixture.scope.dispose();
  expect([...fixture.data]).toEqual([]);
});

test("UI storage clear calls custom bulk removal before per-key removal", async () => {
  const fixture = await open();
  const calls: string[] = [];
  class Custom extends storageModule.StorageSync {
    connect<T>(context: import("../../packages/ui-storage/src/index.ts").StorageSyncContext<T>) { return vue.ref(context.defaultValue()) as import("vue").Ref<T>; }
    clearScope(prefix: string) { calls.push(`clear:${prefix}`); }
    delete(key: string) { calls.push(`delete:${key}`); }
  }
  fixture.use(fixture.storage.scope("child"), new Custom());
  fixture.storage.clear();
  expect(calls).toEqual(["clear:harness:", "delete:harness:child:test:state"]);
  fixture.scope.dispose();
});

test("UI storage queued cross-tab notifications read current persisted state and pagehide flushes", async () => {
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  try {
    const fixture = await open();
    const state = fixture.use(fixture.storage, new storageModule.CrossTabSync({ writeDelayMs: 10000 }));
    const notify = (key: string | null, newValue: string | null) => {
      const event = new Event("storage");
      Object.assign(event, { key, newValue, storageArea: fixture.target });
      events.dispatchEvent(event);
    };
    fixture.data.set("harness:test:state", '{"count":4}');
    notify("harness:test:state", '{"count":1}');
    expect(state.count).toBe(4);
    notify(null, null);
    expect(state.count).toBe(4);
    fixture.data.delete("harness:test:state");
    notify("harness:test:state", '{"count":4}');
    expect(state.count).toBe(0);
    state.count = 6;
    events.dispatchEvent(new Event("pagehide"));
    expect(fixture.data.get("harness:test:state")).toBe('{"count":6}');
    fixture.scope.dispose();
  } finally { vi.unstubAllGlobals(); }
});

test("UI storage aliases share one connector and failed opens release their effects", async () => {
  const fixture = await open();
  let cleanups = 0;
  class Broken extends storageModule.StorageSync {
    connect<T>(): import("vue").Ref<T> {
      vue.onScopeDispose(() => { cleanups++; });
      throw new Error("failed open");
    }
  }
  expect(() => fixture.use(fixture.storage, new Broken())).toThrow("failed open");
  expect(cleanups).toBe(1);
  const state = fixture.use();
  const alias = fixture.storage.scope("test");
  const aliasState = fixture.use(alias);
  const rootAlias = fixture.storage.use("test:test:state", { count: z.number().default(0) });
  aliasState.count = 3;
  expect(rootAlias).toBe(aliasState);
  state.count = 2;
  expect(aliasState.count).toBe(3);
  fixture.storage.clear();
  fixture.scope.dispose();
});


test("UI storage interrupted opens cannot replace a fresh connector", async () => {
  const fixture = await open();
  class Interrupted extends storageModule.StorageSync {
    connect<T>(context: import("../../packages/ui-storage/src/index.ts").StorageSyncContext<T>) {
      fixture.storage.clear();
      return vue.ref(context.defaultValue()) as import("vue").Ref<T>;
    }
  }
  expect(() => fixture.use(fixture.storage, new Interrupted())).toThrow("retired while opening");
  const replacement = fixture.use();
  replacement.count = 5;
  fixture.scope.dispose();
  expect(fixture.data.get("harness:test:state")).toBe('{"count":5}');
});
