import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");
type ConfigModule = typeof import("../../packages/ui-config/src/index.ts");
type TabsModule = typeof import("../../packages/ui-tabs/src/index.ts");
type TabsInternalModule = typeof import("../../packages/ui-tabs/src/types.ts");
type DockviewApi = Parameters<InstanceType<TabsModule["UiTabsService"]>["attach"]>[0];
type SerializedDockview = Parameters<
  InstanceType<TabsModule["UiTabsService"]>["restoreFromLayout"]
>[0];
type EditorModule = typeof import("../../packages/ui-editor/src/index.ts");
type EditorTabModule = typeof import("../../packages/ui-editor/src/tabs/FileEditorTab.ts");
type ResourceUriModule = typeof import("../../packages/ui-editor/src/resource-uri.ts");
type DraftStoreModule = typeof import("../../packages/ui-editor/src/draft-store.ts");
type VariantsModule = typeof import("../../packages/variants/src/index.ts");
type ReactivityModule = typeof import("../../apps/web/src/reactivity.ts");

let harness: HarnessModules;
let di: DiModule;
let fsMod: FsModule;
let storageMod: StorageModule;
let configMod: ConfigModule;
let tabsMod: TabsModule;
let tabsInternalMod: TabsInternalModule;
let editorMod: EditorModule;
let editorTabMod: EditorTabModule;
let resourceUriMod: ResourceUriModule;
let draftStoreMod: DraftStoreModule;
let variantsMod: VariantsModule;
let vue: ReactivityModule;

const reactivityEntry = resolve(process.cwd(), "apps/web/src/reactivity.ts");
const encoder = new TextEncoder();

beforeAll(async () => {
  harness = await createHarnessModules({
    aliases: [{ find: /^reactivity$/, replacement: reactivityEntry }],
  });
  [di, fsMod, storageMod, configMod, tabsMod, tabsInternalMod, editorMod, editorTabMod, resourceUriMod, draftStoreMod, variantsMod, vue] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<ConfigModule>("/packages/ui-config/src/index.ts"),
    harness.load<TabsModule>("/packages/ui-tabs/src/index.ts"),
    harness.load<TabsInternalModule>("/packages/ui-tabs/src/types.ts"),
    harness.load<EditorModule>("/packages/ui-editor/src/index.ts"),
    harness.load<EditorTabModule>("/packages/ui-editor/src/tabs/FileEditorTab.ts"),
    harness.load<ResourceUriModule>("/packages/ui-editor/src/resource-uri.ts"),
    harness.load<DraftStoreModule>("/packages/ui-editor/src/draft-store.ts"),
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
    harness.load<ReactivityModule>("reactivity"),
  ]);
});

afterAll(async () => {
  await harness?.close();
});

function createFakeIndexedDB(): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();
  const schedule = (fn: () => void) => queueMicrotask(fn);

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
        let stores = databases.get(name);
        const needsUpgrade = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db: Record<string, any> = {
          onclose: null,
          objectStoreNames: { contains: (storeName: string) => stores!.has(storeName) },
          createObjectStore: (storeName: string) => {
            if (!stores!.has(storeName)) stores!.set(storeName, new Map());
            return {};
          },
          close: () => {
            db.onclose?.();
          },
          transaction: (storeName: string) => {
            const data = stores!.get(storeName)!;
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
                    if (--pendingOps === 0 && !completed) {
                      completed = true;
                      tx.oncomplete?.({ target: tx });
                    }
                  });
                  return opReq;
                },
                getAll: () => {
                  pendingOps++;
                  const opReq: Record<string, any> = { result: undefined, error: null, onsuccess: null, onerror: null };
                  schedule(() => {
                    opReq.result = [...data.values()].map((item) => structuredClone(item));
                    opReq.onsuccess?.({ target: opReq });
                    if (--pendingOps === 0 && !completed) {
                      completed = true;
                      tx.oncomplete?.({ target: tx });
                    }
                  });
                  return opReq;
                },
                put: (value: { key: string }) => {
                  pendingOps++;
                  data.set(value.key, structuredClone(value));
                  const opReq: Record<string, any> = { result: value.key, error: null, onsuccess: null, onerror: null };
                  schedule(() => {
                    opReq.onsuccess?.({ target: opReq });
                    if (--pendingOps === 0 && !completed) {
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
                    if (--pendingOps === 0 && !completed) {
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
                    if (--pendingOps === 0 && !completed) {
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
        if (needsUpgrade) req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

interface MockFileEntry {
  bytes: Uint8Array;
  version: string;
  mtimeMs: number;
  tooLarge?: boolean;
  size?: number;
}

interface WatchSub {
  readonly targets: readonly import("../../packages/fs/src/index.ts").FsWatchTarget<
    import("../../packages/fs/src/index.ts").OsFsPath
  >[];
  readonly signal?: AbortSignal;
  readonly push: (
    event: import("../../packages/fs/src/index.ts").FsWatchEvent<
      import("../../packages/fs/src/index.ts").OsFsPath
    >,
  ) => void;
  closed: boolean;
}

const FULL_CAPABILITIES = { read: true, write: true, watch: true, listDir: true } as const;
const OFFLINE_CAPABILITIES = { read: false, write: false, watch: false, listDir: false } as const;

function createMemoryFsProvider() {
  const files = new Map<string, MockFileEntry>();
  const capabilitiesByHarness = new Map<string, import("../../packages/fs/src/index.ts").FsCapabilities>();
  const watchSubs = new Set<WatchSub>();
  const readCalls: Array<{ path: import("../../packages/fs/src/index.ts").OsFsPath; maxBytes?: number }> = [];
  const writeCalls: Array<{
    path: import("../../packages/fs/src/index.ts").OsFsPath;
    options?: import("../../packages/fs/src/index.ts").FsWriteOptions;
  }> = [];
  let readInterceptor:
    | ((
        path: import("../../packages/fs/src/index.ts").OsFsPath,
        defaultRead: () => Promise<import("../../packages/fs/src/index.ts").FsReadResult>,
      ) => Promise<import("../../packages/fs/src/index.ts").FsReadResult>)
    | undefined;
  let versionSeq = 0;

  const setFile = (
    path: import("../../packages/fs/src/index.ts").OsFsPath,
    content: string | Uint8Array,
    opts?: { version?: string; mtimeMs?: number; tooLarge?: boolean; size?: number },
  ) => {
    const bytes = typeof content === "string" ? encoder.encode(content) : content;
    files.set(path.key, {
      bytes,
      version: opts?.version ?? `v${++versionSeq}`,
      mtimeMs: opts?.mtimeMs ?? 1000 + versionSeq,
      tooLarge: opts?.tooLarge,
      size: opts?.size,
    });
  };

  const emitWatch = (
    event: import("../../packages/fs/src/index.ts").FsWatchEvent<
      import("../../packages/fs/src/index.ts").OsFsPath
    >,
  ) => {
    for (const sub of watchSubs) {
      if (sub.closed) continue;
      if (
        sub.targets.some(
          (t) =>
            t.path.equals(event.path) ||
            ((event.type === "reset" || event.type === "overflow") &&
              t.path instanceof fsMod.OsFsPath &&
              event.path instanceof fsMod.OsFsPath &&
              t.path.isWithin(event.path)),
        )
      ) {
        sub.push(event);
      }
    }
  };

  const provider: import("../../packages/fs/src/index.ts").FsProvider<
    import("../../packages/fs/src/index.ts").OsFsPath
  > = {
    type: fsMod.OsFsPath,
    capabilities: (path) => {
      return capabilitiesByHarness.get(path.harnessId) ?? FULL_CAPABILITIES;
    },
    stat: async (path) => {
      const entry = files.get(path.key);
      if (!entry) {
        throw new fsMod.FsError(fsMod.FsNotFoundError.create({ path }), `Not found: ${path.path}`);
      }
      return {
        type: "file",
        size: entry.size ?? entry.bytes.byteLength,
        mtimeMs: entry.mtimeMs,
        version: entry.version,
        writable: true,
      };
    },
    read: async (path, options) => {
      readCalls.push({ path, maxBytes: options?.maxBytes });
      const defaultRead = async () => {
        const entry = files.get(path.key);
        if (!entry) {
          throw new fsMod.FsError(fsMod.FsNotFoundError.create({ path }), `Not found: ${path.path}`);
        }
        const size = entry.size ?? entry.bytes.byteLength;
        if (entry.tooLarge || (options?.maxBytes !== undefined && size > options.maxBytes)) {
          return {
            bytes: new Uint8Array(0),
            size,
            mtimeMs: entry.mtimeMs,
            version: entry.version,
            tooLarge: true,
          };
        }
        return {
          bytes: entry.bytes,
          size,
          mtimeMs: entry.mtimeMs,
          version: entry.version,
          tooLarge: false,
        };
      };
      return readInterceptor ? readInterceptor(path, defaultRead) : defaultRead();
    },
    write: async (path, bytes, options) => {
      writeCalls.push({ path, options });
      const entry = files.get(path.key);
      const create = options?.create ?? false;
      const overwrite = options?.overwrite ?? true;
      if (options?.expectedVersion !== undefined) {
        if (!entry) {
          throw new fsMod.FsError(fsMod.FsNotFoundError.create({ path }), `Not found: ${path.path}`);
        }
        if (options.expectedVersion !== entry.version) {
          throw new fsMod.FsError(
            fsMod.FsConflictError.create({ path, actualVersion: entry.version }),
            "Version mismatch",
          );
        }
      } else if (create) {
        if (entry && !overwrite) {
          throw new fsMod.FsError(
            fsMod.FsAlreadyExistsError.create({ path }),
            `Already exists: ${path.path}`,
          );
        }
      } else if (!entry) {
        throw new fsMod.FsError(fsMod.FsNotFoundError.create({ path }), `Not found: ${path.path}`);
      }
      const nextVersion = `v${++versionSeq}`;
      const nextMtime = 1000 + versionSeq;
      pathsByKey.set(path.key, path);
      files.set(path.key, { bytes: new Uint8Array(bytes), version: nextVersion, mtimeMs: nextMtime });
      return { size: bytes.byteLength, mtimeMs: nextMtime, version: nextVersion };
    },
    rename: async (from, to, options) => {
      if (from.harnessId !== to.harnessId || from.executorId !== to.executorId) {
        throw new fsMod.FsError(
          fsMod.FsCrossTargetError.create({ from, to }),
          "Cross target rename",
        );
      }
      const exact = files.get(from.key);
      if (exact && options?.expectedVersion !== undefined && options.expectedVersion !== exact.version) {
        throw new fsMod.FsError(
          fsMod.FsConflictError.create({ path: from, actualVersion: exact.version }),
          "Version mismatch",
        );
      }
      return { path: to, version: exact ? `v${++versionSeq}` : undefined };
    },
    async *watch(targets, signal) {
      const queue: import("../../packages/fs/src/index.ts").FsWatchEvent<
        import("../../packages/fs/src/index.ts").OsFsPath
      >[] = [];
      let wake: (() => void) | undefined;
      const notify = () => {
        const fn = wake;
        wake = undefined;
        fn?.();
      };
      const sub: WatchSub = {
        targets,
        signal,
        push: (ev) => {
          queue.push(ev);
          notify();
        },
        closed: false,
      };
      watchSubs.add(sub);
      signal?.addEventListener("abort", notify, { once: true });
      try {
        while (!signal?.aborted) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          await new Promise<void>((r) => {
            wake = r;
          });
        }
      } finally {
        sub.closed = true;
        watchSubs.delete(sub);
        signal?.removeEventListener("abort", notify);
      }
    },
  };

  // Keep path objects so rename can move folder trees accurately in memory
  const pathsByKey = new Map<string, import("../../packages/fs/src/index.ts").OsFsPath>();
  const setFileTracked = (
    path: import("../../packages/fs/src/index.ts").OsFsPath,
    content: string | Uint8Array,
    opts?: { version?: string; mtimeMs?: number; tooLarge?: boolean; size?: number },
  ) => {
    pathsByKey.set(path.key, path);
    setFile(path, content, opts);
  };

  provider.rename = async (from, to, options) => {
    if (from.harnessId !== to.harnessId || from.executorId !== to.executorId) {
      throw new fsMod.FsError(
        fsMod.FsCrossTargetError.create({ from, to }),
        "Cross target rename",
      );
    }
    const exact = files.get(from.key);
    if (exact && options?.expectedVersion !== undefined && options.expectedVersion !== exact.version) {
      throw new fsMod.FsError(
        fsMod.FsConflictError.create({ path: from, actualVersion: exact.version }),
        "Version mismatch",
      );
    }
    const entriesToMove: Array<{
      oldKey: string;
      nextPath: import("../../packages/fs/src/index.ts").OsFsPath;
      entry: MockFileEntry;
    }> = [];
    for (const [key, storedPath] of pathsByKey) {
      if (!storedPath.isWithin(from)) continue;
      const rel = storedPath.relativeTo(from);
      if (rel === undefined) continue;
      const nextPath = rel === "" ? to : to.join(...rel.split("/"));
      const entry = files.get(key);
      if (entry) entriesToMove.push({ oldKey: key, nextPath, entry });
    }
    let nextExactVersion: string | undefined;
    for (const { oldKey, nextPath, entry } of entriesToMove) {
      files.delete(oldKey);
      pathsByKey.delete(oldKey);
      const nextVersion = oldKey === from.key ? `v${++versionSeq}` : entry.version;
      if (oldKey === from.key) nextExactVersion = nextVersion;
      files.set(nextPath.key, { ...entry, version: nextVersion });
      pathsByKey.set(nextPath.key, nextPath);
    }
    return { path: to, version: nextExactVersion };
  };

  return {
    provider,
    files,
    setFile: setFileTracked,
    deleteFile: (path: import("../../packages/fs/src/index.ts").OsFsPath) => {
      files.delete(path.key);
      pathsByKey.delete(path.key);
    },
    setCapabilities: (
      harnessId: string,
      caps: import("../../packages/fs/src/index.ts").FsCapabilities,
    ) => {
      capabilitiesByHarness.set(harnessId, caps);
    },
    setReadInterceptor: (fn: typeof readInterceptor) => {
      readInterceptor = fn;
    },
    readCalls,
    writeCalls,
    watchSubs,
    emitWatch,
  };
}

function createMockDock() {
  const panels = new Map<string, any>();
  const groups = [{ id: "group-1", panels: [] as any[], activePanel: undefined as any }];
  const removeListeners = new Set<(panel: any) => void>();
  const api = {
    groups,
    get panels() {
      return [...panels.values()];
    },
    get activeGroup() {
      return groups[0];
    },
    get activePanel() {
      return groups[0]!.activePanel;
    },
    getPanel: (id: string) => panels.get(id),
    getGroup: (id: string) => groups.find((g) => g.id === id),
    addPanel: vi.fn((opts: any) => {
      const panel = {
        id: opts.id,
        group: groups[0],
        params: opts.params,
        api: {
          setTitle: vi.fn(),
          setActive: vi.fn(() => {
            groups[0]!.activePanel = panel;
          }),
          close: vi.fn(() => {
            if (!panels.delete(opts.id)) return;
            groups[0]!.panels = groups[0]!.panels.filter((p) => p !== panel);
            if (groups[0]!.activePanel === panel) {
              groups[0]!.activePanel = groups[0]!.panels[0];
            }
            for (const listener of removeListeners) listener(panel);
          }),
          isPinned: Boolean(opts.pinned),
          moveTo: vi.fn(),
          updateParameters: vi.fn((nextParams: Record<string, unknown>) => {
            panel.params = { ...panel.params, ...nextParams };
          }),
        },
        view: {
          content: {
            element: {
              addEventListener: vi.fn(),
              removeEventListener: vi.fn(),
              contains: () => false,
            },
          },
        },
      };
      panels.set(opts.id, panel);
      groups[0]!.panels.push(panel);
      if (!opts.inactive) groups[0]!.activePanel = panel;
      return panel;
    }),
    fromJSON: vi.fn((layout: SerializedDockview) => {
      for (const entry of Object.values(layout.panels) as Array<{
        id: string;
        title?: string;
        params?: Record<string, unknown>;
      }>) {
        api.addPanel({ id: entry.id, title: entry.title, params: entry.params });
      }
    }),
    onDidLayoutChange: () => ({ dispose() {} }),
    onDidActivePanelChange: () => ({ dispose() {} }),
    onDidActiveGroupChange: () => ({ dispose() {} }),
    onDidAddPanel: () => ({ dispose() {} }),
    onDidAddGroup: () => ({ dispose() {} }),
    onDidRemoveGroup: () => ({ dispose() {} }),
    onDidPanelPinnedChange: () => ({ dispose() {} }),
    onWillDragPanel: () => ({ dispose() {} }),
    onWillShowOverlay: () => ({ dispose() {} }),
    onWillDrop: () => ({ dispose() {} }),
    onDidMovePanel: () => ({ dispose() {} }),
    onDidRemovePanel: (listener: (panel: any) => void) => {
      removeListeners.add(listener);
      return {
        dispose() {
          removeListeners.delete(listener);
        },
      };
    },
  };
  return api as unknown as DockviewApi & { fromJSON: ReturnType<typeof vi.fn> };
}

async function createEditorHarness(opts?: { idb?: IDBFactory | null }) {
  const memFs = createMemoryFsProvider();
  const idb = opts?.idb === undefined ? createFakeIndexedDB() : opts.idb;
  const root = di.Scope.createRoot();
  root.provideAll([
    storageMod.UiStorageService,
    configMod.UiConfigService,
    tabsMod.UiTabsService,
    fsMod.FsService,
    di.createDescriptor(editorMod.UiEditorService, {
      draftStore: { indexedDB: idb, debounceMs: 0 },
    }),
  ]);
  await root.ready();
  root.setup(() => {
    root.get(fsMod.FsService).useProvider(memFs.provider);
  });
  const editor = root.get(editorMod.UiEditorService);
  const tabs = root.get(tabsMod.UiTabsService);
  return { root, editor, tabs, memFs, idb };
}

describe("UiEditorService (FsService migration + IndexedDB drafts)", () => {
  it("shares working copy for identical OsFsPath, keeps path markRaw, decodes UTF-8/binary/tooLarge", async () => {
    const { root, editor, memFs } = await createEditorHarness();
    const h1 = "h_one" as HarnessId;
    const textPath = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/packages/foo/main.ts" });
    const binPath = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/image.bin" });
    const largePath = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/big.log" });

    memFs.setFile(textPath, "export const x = 1;\n");
    memFs.setFile(binPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    memFs.setFile(largePath, "x", { size: 3 * 1024 * 1024, tooLarge: true });

    const docA = await editor.openDocument(textPath);
    const sameFromNestedRoot = fsMod.OsFsPath.create({
      harnessId: h1,
      path: "/repo/packages/foo",
    }).join("main.ts");
    const docB = await editor.openDocument(sameFromNestedRoot);

    expect(docA).toBe(docB);
    expect(docA.id).toBe(docB.id);
    expect(docA.key).toBe(textPath.key);
    expect(vue.isProxy(docA.path)).toBe(false);
    expect(docA.content).toBe("export const x = 1;\n");
    expect(docA.binary).toBe(false);
    expect(docA.tooLarge).toBe(false);
    expect(memFs.readCalls[0]?.maxBytes).toBe(2 * 1024 * 1024);

    const binDoc = await editor.openDocument(binPath);
    expect(binDoc.binary).toBe(true);
    expect(binDoc.content).toBe("");

    const largeDoc = await editor.openDocument(largePath);
    expect(largeDoc.tooLarge).toBe(true);
    expect(largeDoc.binary).toBe(false);

    root.dispose();
  });

  it("isolates working copies, saves, and watch events for identical OS paths across different harnesses", async () => {
    const { root, editor, memFs } = await createEditorHarness();
    const pathA = fsMod.OsFsPath.create({ harnessId: "h_a" as HarnessId, path: "/repo/main.ts" });
    const pathB = fsMod.OsFsPath.create({ harnessId: "h_b" as HarnessId, path: "/repo/main.ts" });

    memFs.setFile(pathA, "from A");
    memFs.setFile(pathB, "from B");

    const docA = await editor.openDocument(pathA);
    const docB = await editor.openDocument(pathB);

    expect(docA).not.toBe(docB);
    expect(docA.id).not.toBe(docB.id);
    expect(docA.key).not.toBe(docB.key);

    editor.updateContent(pathA, "edited A");
    expect(editor.isDirty(docA.path)).toBe(true);
    expect(editor.isDirty(docB.path)).toBe(false);
    expect(docB.content).toBe("from B");

    // External update on B must not affect A
    memFs.setFile(pathB, "updated B on disk");
    memFs.emitWatch({ type: "change", path: pathB });
    await vi.waitFor(() => expect(docB.content).toBe("updated B on disk"));
    expect(docA.content).toBe("edited A");
    expect(docA.externalChanged).toBe(false);

    await editor.saveDocument(pathA);
    expect(editor.isDirty(docA.path)).toBe(false);
    expect(new TextDecoder().decode(memFs.files.get(pathA.key)!.bytes)).toBe("edited A");
    expect(new TextDecoder().decode(memFs.files.get(pathB.key)!.bytes)).toBe("updated B on disk");

    root.dispose();
  });

  it("batch-migrates open docs (preserving doc.id), IndexedDB drafts, tab descriptors, and watches on folder rename", async () => {
    const { root, editor, tabs, memFs, idb } = await createEditorHarness();
    const dock = createMockDock();
    tabs.attach(dock);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({ descriptor: editorMod.FileEditorTabDescriptor, component: {} as never });
      tabs.useRenderer({ descriptor: editorMod.DiffEditorTabDescriptor, component: {} as never });
    });

    const h1 = "h_main" as HarnessId;
    const srcDir = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/src" });
    const libDir = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/lib" });
    const fileA = srcDir.join("a.ts");
    const fileB = srcDir.join("nested", "b.ts");
    const fileUnopened = srcDir.join("unopened.ts");
    const fileOther = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/other/c.ts" });

    memFs.setFile(fileA, "const a = 1;");
    memFs.setFile(fileB, "const b = 2;");
    memFs.setFile(fileOther, "const c = 3;");

    // Pre-seed an unopened draft inside /repo/src
    const preStore = new draftStoreMod.EditorDraftStore({ indexedDB: idb, debounceMs: 0 });
    await preStore.saveNow({
      key: fileUnopened.key,
      path: variantsMod.ExtensibleVariants.serialize(fileUnopened),
      content: "unopened draft",
      savedContent: "unopened orig",
      savedVersion: "v99",
      mtimeMs: 500,
      updatedAt: 500,
    });
    preStore.dispose();

    const tabA = await editorMod.openFileEditorTab(tabs, editor, { path: fileA, preview: true });
    await editorMod.openDiffEditorTab(tabs, editor, { original: fileA, modified: fileB });
    const docA = editor.getDocument(fileA)!;
    const docB = editor.getDocument(fileB)!;
    const docOther = await editor.openDocument(fileOther);
    const originalIdA = docA.id;
    const originalIdB = docB.id;

    editor.updateContent(fileA, "const a = 42;");
    await editor.flushDrafts();
    // Re-set previewPath on fileB to verify previewPath migration too
    editor.previewPath.value = fileB.key;

    await editor.renamePath(srcDir, libDir);

    const movedA = libDir.join("a.ts");
    const movedB = libDir.join("nested", "b.ts");
    const movedUnopened = libDir.join("unopened.ts");

    // Same doc instances & IDs preserved (keeps Monaco model intact)
    expect(editor.getDocument(fileA)).toBeUndefined();
    expect(editor.getDocument(movedA)).toBe(docA);
    expect(docA.id).toBe(originalIdA);
    expect(docA.path.equals(movedA)).toBe(true);
    expect(docA.content).toBe("const a = 42;");
    expect(editor.isDirty(docA.path)).toBe(true);

    expect(editor.getDocument(fileB)).toBeUndefined();
    expect(editor.getDocument(movedB)).toBe(docB);
    expect(docB.id).toBe(originalIdB);
    expect(docB.path.equals(movedB)).toBe(true);
    expect(editor.previewPath.value).toBe(movedB.key);

    // Unrelated doc untouched
    expect(editor.getDocument(fileOther)).toBe(docOther);

    // Tab descriptors & Dockview parameters migrated
    expect(tabA.descriptor.path?.equals(movedA)).toBe(true);
    const diffTab = [...tabs.tabs.values()].find((t) => t.descriptor instanceof editorMod.DiffEditorTabDescriptor)!;
    const diffDesc = diffTab.descriptor as InstanceType<EditorModule["DiffEditorTabDescriptor"]>;
    expect(diffDesc.originalPath?.equals(movedA)).toBe(true);
    expect(diffDesc.path?.equals(movedB)).toBe(true);
    const dockPanelA = dock.getPanel(tabA.tabId) as any;
    expect(dockPanelA.api.updateParameters).toHaveBeenCalled();

    // IndexedDB drafts migrated for both open and unopened files
    const checkStore = new draftStoreMod.EditorDraftStore({ indexedDB: idb, debounceMs: 0 });
    expect(await checkStore.load(fileA.key)).toBeUndefined();
    expect((await checkStore.load(movedA.key))?.content).toBe("const a = 42;");
    expect(await checkStore.load(fileUnopened.key)).toBeUndefined();
    expect((await checkStore.load(movedUnopened.key))?.content).toBe("unopened draft");
    checkStore.dispose();

    // Watch migrated to movedB
    const activeWatchPaths = [...memFs.watchSubs].flatMap((s) => s.targets.map((t) => t.path.key));
    expect(activeWatchPaths).not.toContain(fileA.key);
    expect(activeWatchPaths).not.toContain(fileB.key);
    expect(activeWatchPaths).toContain(movedA.key);
    expect(activeWatchPaths).toContain(movedB.key);

    // Emitting change on movedB updates docB
    memFs.setFile(movedB, "const b = 200;");
    memFs.emitWatch({ type: "change", path: movedB });
    await vi.waitFor(() => expect(docB.content).toBe("const b = 200;"));

    uiScope.stop();
    root.dispose();
  });

  it("ignores stale out-of-order watch reads via monotonic readEpoch and never overwrites dirty edits", async () => {
    const { root, editor, memFs } = await createEditorHarness();
    const file = fsMod.OsFsPath.create({ harnessId: "h_1" as HarnessId, path: "/repo/race.ts" });
    memFs.setFile(file, "v0", { version: "v0" });

    const doc = await editor.openDocument(file);
    expect(doc.content).toBe("v0");

    // Gate two watch-triggered reads so read1 resolves AFTER read2
    const slowRead1 = Promise.withResolvers<import("../../packages/fs/src/index.ts").FsReadResult>();
    const fastRead2 = Promise.withResolvers<import("../../packages/fs/src/index.ts").FsReadResult>();
    let watchReadIndex = 0;
    memFs.setReadInterceptor(async (_path, defaultRead) => {
      watchReadIndex++;
      if (watchReadIndex === 1) return slowRead1.promise;
      if (watchReadIndex === 2) return fastRead2.promise;
      return defaultRead();
    });

    memFs.emitWatch({ type: "change", path: file });
    await vi.waitFor(() => expect(watchReadIndex).toBe(1));
    memFs.emitWatch({ type: "change", path: file });
    await vi.waitFor(() => expect(watchReadIndex).toBe(2));

    // Newer read2 resolves first
    fastRead2.resolve({
      bytes: encoder.encode("v2-latest"),
      size: 9,
      mtimeMs: 2000,
      version: "v2",
      tooLarge: false,
    });
    await vi.waitFor(() => expect(doc.content).toBe("v2-latest"));

    // Stale read1 resolves later — must be dropped!
    slowRead1.resolve({
      bytes: encoder.encode("v1-stale"),
      size: 8,
      mtimeMs: 1500,
      version: "v1",
      tooLarge: false,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(doc.content).toBe("v2-latest");
    expect(doc.version).toBe("v2");

    // Dirty edits: echo with same version is ignored; new version flags externalChanged without clobbering
    memFs.setReadInterceptor(undefined);
    editor.updateContent(file, "local-dirty");
    memFs.setFile(file, "v2-latest", { version: "v2", mtimeMs: 2000 });
    memFs.emitWatch({ type: "change", path: file });
    await new Promise((r) => setTimeout(r, 15));
    expect(doc.externalChanged).toBe(false);
    expect(doc.content).toBe("local-dirty");

    memFs.setFile(file, "v3-external", { version: "v3", mtimeMs: 3000 });
    memFs.emitWatch({ type: "change", path: file });
    await vi.waitFor(() => expect(doc.externalChanged).toBe(true));
    expect(doc.content).toBe("local-dirty");

    // Closing document aborts its independent watch
    expect(memFs.watchSubs.size).toBe(1);
    editor.closeDocument(file);
    await vi.waitFor(() => expect(memFs.watchSubs.size).toBe(0));

    root.dispose();
  });

  it("restores IndexedDB drafts offline with conservative read-only capabilities without triggering fs.read, and reconciles on reconnect", async () => {
    const idb = createFakeIndexedDB();
    const hRemote = "h_remote" as HarnessId;
    const pathUnchanged = fsMod.OsFsPath.create({ harnessId: hRemote, path: "/app/same.ts" });
    const pathRebuilt = fsMod.OsFsPath.create({ harnessId: hRemote, path: "/app/rebuilt.ts" });
    const pathDeleted = fsMod.OsFsPath.create({ harnessId: hRemote, path: "/app/deleted.ts" });

    // Seed drafts as if persisted before restart
    const seed = new draftStoreMod.EditorDraftStore({ indexedDB: idb, debounceMs: 0 });
    await seed.saveNow({
      key: pathUnchanged.key,
      path: variantsMod.ExtensibleVariants.serialize(pathUnchanged),
      content: "draft-same",
      savedContent: "orig-same",
      savedVersion: "containerA:1",
      mtimeMs: 100,
      updatedAt: 100,
    });
    await seed.saveNow({
      key: pathRebuilt.key,
      path: variantsMod.ExtensibleVariants.serialize(pathRebuilt),
      content: "draft-rebuilt",
      savedContent: "orig-rebuilt",
      savedVersion: "containerA:2",
      mtimeMs: 100,
      updatedAt: 101,
    });
    await seed.saveNow({
      key: pathDeleted.key,
      path: variantsMod.ExtensibleVariants.serialize(pathDeleted),
      content: "draft-deleted",
      savedContent: "orig-deleted",
      savedVersion: "containerA:3",
      mtimeMs: 100,
      updatedAt: 102,
    });
    seed.dispose();

    const { root, editor, memFs } = await createEditorHarness({ idb });
    memFs.setCapabilities(hRemote, OFFLINE_CAPABILITIES);

    const [docSame, docRebuilt, docDeleted] = await Promise.all([
      editor.openDocument(pathUnchanged),
      editor.openDocument(pathRebuilt),
      editor.openDocument(pathDeleted),
    ]);

    // Zero fs.read calls while offline (no implicit SSH/remote connect!)
    expect(memFs.readCalls.length).toBe(0);
    for (const doc of [docSame, docRebuilt, docDeleted]) {
      expect(doc.offline).toBe(true);
      expect(doc.capabilities.write).toBe(false);
      expect(doc.error).toBeUndefined();
      expect(doc.errorReason).toBeInstanceOf(fsMod.FsOfflineError);
      expect(vue.isProxy(doc.errorReason)).toBe(false);
    }
    expect(docSame.content).toBe("draft-same");
    expect(docRebuilt.content).toBe("draft-rebuilt");
    expect(docDeleted.content).toBe("draft-deleted");
    await expect(editor.saveDocument(pathUnchanged)).rejects.toThrow("Target is offline");

    // Reconnect: same unchanged, rebuilt has new fsInstanceId version, deleted is missing (not-found)
    memFs.setFile(pathUnchanged, "orig-same", { version: "containerA:1" });
    memFs.setFile(pathRebuilt, "orig-rebuilt", { version: "containerB:2" });
    memFs.setCapabilities(hRemote, FULL_CAPABILITIES);

    await editor.refreshOfflineDocuments(hRemote);

    // 1. Unchanged: online, writable, draft intact, save succeeds and clears draft
    expect(docSame.offline).toBe(false);
    expect(docSame.capabilities.write).toBe(true);
    expect(docSame.externalChanged).toBe(false);
    expect(docSame.content).toBe("draft-same");
    await editor.saveDocument(pathUnchanged);
    expect(editor.isDirty(docSame.path)).toBe(false);
    expect(new TextDecoder().decode(memFs.files.get(pathUnchanged.key)!.bytes)).toBe("draft-same");

    // 2. Container rebuilt / externally modified: draft preserved, flagged externalChanged, blind save hits conflict
    expect(docRebuilt.offline).toBe(false);
    expect(docRebuilt.externalChanged).toBe(true);
    expect(docRebuilt.content).toBe("draft-rebuilt");
    expect(docRebuilt.version).toBe("containerA:2");
    await expect(editor.saveDocument(pathRebuilt)).rejects.toSatisfy(
      (err: unknown) => err instanceof fsMod.FsError && err.reason instanceof fsMod.FsConflictError,
    );

    // 3. Deleted while offline: draft preserved, flagged externalDeleted
    expect(docDeleted.offline).toBe(false);
    expect(docDeleted.externalDeleted).toBe(true);
    expect(docDeleted.errorReason).toBeInstanceOf(fsMod.FsNotFoundError);
    expect(docDeleted.content).toBe("draft-deleted");

    root.dispose();
  });

  it("serializes FsPath in FileEditorTabDescriptor/DiffEditorTabDescriptor and degrades legacy tabs per-panel", async () => {
    const { root, tabs } = await createEditorHarness();
    const dock = createMockDock();
    tabs.attach(dock);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({ descriptor: editorMod.FileEditorTabDescriptor, component: {} as never });
      tabs.useRenderer({ descriptor: editorMod.DiffEditorTabDescriptor, component: {} as never });
    });

    const p1 = fsMod.OsFsPath.create({ harnessId: "h_1" as HarnessId, path: "/repo/new.ts" });
    const p2 = fsMod.OsFsPath.create({ harnessId: "h_1" as HarnessId, path: "/repo/orig.ts" });

    const validFileDesc = new editorMod.FileEditorTabDescriptor({ documentId: 1, path: p1, name: "new.ts" });
    const validDiffDesc = new editorMod.DiffEditorTabDescriptor({
      originalDocumentId: 2,
      originalPath: p2,
      documentId: 1,
      path: p1,
      name: "orig.ts ↔ new.ts",
    });

    const layout = {
      grid: { root: { type: "branch", data: [] }, width: 800, height: 600, orientation: "HORIZONTAL" },
      panels: {
        "tab-1": {
          id: "tab-1",
          contentComponent: "extension",
          title: "legacy.ts",
          params: {
            tabId: "tab-1",
            // Pre-PR 4 legacy descriptor without FsPath
            input: {
              $variants: ["harness:web:file-editor"],
              documentId: 9,
              root: "/repo",
              relativePath: "legacy.ts",
              name: "legacy.ts",
            },
          },
        },
        "tab-2": {
          id: "tab-2",
          contentComponent: "extension",
          title: "new.ts",
          params: { tabId: "tab-2", input: variantsMod.ExtensibleVariants.serialize(validFileDesc) },
        },
        "tab-3": {
          id: "tab-3",
          contentComponent: "extension",
          title: "orig.ts ↔ new.ts",
          params: { tabId: "tab-3", input: variantsMod.ExtensibleVariants.serialize(validDiffDesc) },
        },
      },
    } as unknown as SerializedDockview;

    expect(tabs.restoreFromLayout(layout, new Set())).toBe(true);
    expect(tabs.get("tab-1")?.descriptor).toBeInstanceOf(tabsInternalMod.DegradedTabDescriptor);
    expect(tabs.get("tab-1")?.title).toBe("legacy.ts");

    const restoredFile = tabs.get("tab-2")?.descriptor as InstanceType<EditorModule["FileEditorTabDescriptor"]>;
    expect(restoredFile).toBeInstanceOf(editorMod.FileEditorTabDescriptor);
    expect(restoredFile.path?.equals(p1)).toBe(true);
    expect(restoredFile.key).toBe(`file:${p1.key}`);

    const restoredDiff = tabs.get("tab-3")?.descriptor as InstanceType<EditorModule["DiffEditorTabDescriptor"]>;
    expect(restoredDiff).toBeInstanceOf(editorMod.DiffEditorTabDescriptor);
    expect(restoredDiff.originalPath?.equals(p2)).toBe(true);
    expect(restoredDiff.path?.equals(p1)).toBe(true);

    uiScope.stop();
    root.dispose();
  });

  it("recreates externally deleted files with atomic wx write and surfaces EEXIST as externalChanged", async () => {
    const { root, editor, memFs, idb } = await createEditorHarness();
    const file = fsMod.OsFsPath.create({
      harnessId: "h_1" as HarnessId,
      path: "/repo/recoverable.ts",
    });
    memFs.setFile(file, "initial");

    const doc = await editor.openDocument(file);
    editor.updateContent(file, "recovered buffer");
    await editor.flushDrafts();

    // External unlink marks document externalDeleted
    memFs.deleteFile(file);
    memFs.emitWatch({ type: "unlink", path: file });
    await vi.waitFor(() => expect(doc.externalDeleted).toBe(true));

    // Save recreates the file via { create: true, overwrite: false }
    await editor.saveDocument(file);
    expect(memFs.writeCalls.at(-1)?.options).toEqual({ create: true, overwrite: false });
    expect(doc.externalDeleted).toBe(false);
    expect(doc.externalChanged).toBe(false);
    expect(editor.isDirty(doc.path)).toBe(false);
    expect(new TextDecoder().decode(memFs.files.get(file.key)!.bytes)).toBe("recovered buffer");

    const checkStore = new draftStoreMod.EditorDraftStore({ indexedDB: idb, debounceMs: 0 });
    expect(await checkStore.load(file.key)).toBeUndefined();
    checkStore.dispose();

    // Concurrent-recreate race: unlinked, then recreated externally before user saves -> already-exists
    editor.updateContent(file, "second edit");
    memFs.deleteFile(file);
    memFs.emitWatch({ type: "unlink", path: file });
    await vi.waitFor(() => expect(doc.externalDeleted).toBe(true));

    memFs.setFile(file, "concurrent external file");
    await expect(editor.saveDocument(file)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof fsMod.FsError && err.reason instanceof fsMod.FsAlreadyExistsError,
    );
    expect(memFs.writeCalls.at(-1)?.options).toEqual({ create: true, overwrite: false });
    expect(doc.externalDeleted).toBe(false);
    expect(doc.externalChanged).toBe(true);
    expect(doc.errorReason).toBeInstanceOf(fsMod.FsAlreadyExistsError);
    expect(new TextDecoder().decode(memFs.files.get(file.key)!.bytes)).toBe(
      "concurrent external file",
    );

    root.dispose();
  });

  it("resolves POSIX, Windows drive, and Windows UNC legacy roots via OsFsPath.create().join()", async () => {
    const { root, editor, memFs } = await createEditorHarness();
    const localId = "local" as HarnessId;

    const posixPath = fsMod.OsFsPath.create({
      harnessId: localId,
      path: "/repo/src/a.ts",
    });
    const posixDoubleSlashPath = fsMod.OsFsPath.create({
      harnessId: localId,
      path: "/server/share/d.ts",
    });
    const winDrivePath = fsMod.OsFsPath.create({
      harnessId: localId,
      path: "C:\\Users\\dev\\repo\\src\\b.ts",
    });
    const uncPath = fsMod.OsFsPath.create({
      harnessId: localId,
      path: "\\\\server\\share\\repo\\src\\c.ts",
    });

    memFs.setFile(posixPath, "posix-ok");
    memFs.setFile(posixDoubleSlashPath, "posix-double-slash-ok");
    memFs.setFile(winDrivePath, "drive-ok");
    memFs.setFile(uncPath, "unc-ok");

    const docPosix = await editor.openDocument(
      fsMod.OsFsPath.create({ harnessId: localId, path: "/repo" }).join("src/a.ts"),
    );
    const docDoubleSlash = await editor.openDocument(
      fsMod.OsFsPath.create({ harnessId: localId, path: "/server/share" }).join("d.ts"),
    );
    const docDrive = await editor.openDocument(
      fsMod.OsFsPath.create({ harnessId: localId, path: "C:\\Users\\dev\\repo" }).join("src/b.ts"),
    );
    const docUnc = await editor.openDocument(
      fsMod.OsFsPath.create({ harnessId: localId, path: "\\\\server\\share\\repo" }).join("src/c.ts"),
    );

    expect(docPosix.path.equals(posixPath)).toBe(true);
    expect(docPosix.content).toBe("posix-ok");
    expect(docDoubleSlash.path.equals(posixDoubleSlashPath)).toBe(true);
    expect(docDoubleSlash.content).toBe("posix-double-slash-ok");
    expect(docDrive.path.equals(winDrivePath)).toBe(true);
    expect(docDrive.content).toBe("drive-ok");
    expect(docUnc.path.equals(uncPath)).toBe(true);
    expect(docUnc.content).toBe("unc-ok");

    root.dispose();
  });

  it("never collides on stale persisted documentId after reload and closes unrelated tabs cleanly", async () => {
    const { root, editor, tabs, memFs } = await createEditorHarness();
    const dock = createMockDock();
    tabs.attach(dock);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({ descriptor: editorMod.FileEditorTabDescriptor, component: {} as never });
      tabs.useRenderer({ descriptor: editorMod.DiffEditorTabDescriptor, component: {} as never });
    });

    const h1 = "h_reload" as HarnessId;
    const fileA = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/a.ts" });
    const fileB = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/b.ts" });
    const fileC = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/c.ts" });
    memFs.setFile(fileA, "content A");
    memFs.setFile(fileB, "content B");
    memFs.setFile(fileC, "content C");

    // Simulate layout persisted from a previous session where fileB had documentId: 1
    // and diff (fileC <-> fileB) had originalDocumentId: 1, documentId: 2.
    const staleFileDesc = new editorMod.FileEditorTabDescriptor({
      documentId: 1,
      path: fileB,
      name: "b.ts",
    });
    const staleDiffDesc = new editorMod.DiffEditorTabDescriptor({
      originalDocumentId: 1,
      originalPath: fileC,
      documentId: 2,
      path: fileB,
    });
    const savedLayout = {
      grid: { root: { type: "branch", data: [] }, width: 800, height: 600, orientation: "HORIZONTAL" },
      panels: {
        "tab-1": {
          id: "tab-1",
          contentComponent: "extension",
          title: "b.ts",
          params: { tabId: "tab-1", input: variantsMod.ExtensibleVariants.serialize(staleFileDesc) },
        },
        "tab-2": {
          id: "tab-2",
          contentComponent: "extension",
          title: "c.ts ↔ b.ts",
          params: { tabId: "tab-2", input: variantsMod.ExtensibleVariants.serialize(staleDiffDesc) },
        },
      },
    } as unknown as SerializedDockview;

    expect(tabs.restoreFromLayout(savedLayout, new Set())).toBe(true);

    // Open unrelated fileA first — it gets id: 1 in this fresh session.
    const tabA = await editorMod.openFileEditorTab(tabs, editor, { path: fileA });
    const docA = editor.getDocument(fileA)!;
    expect(docA.id).toBe(1);

    const restoredFileTab = tabs.get("tab-1")!;
    const restoredFileDesc = restoredFileTab.descriptor as InstanceType<
      EditorModule["FileEditorTabDescriptor"]
    >;
    expect(restoredFileDesc.documentId).toBe(1);

    // Path-first lookup must NOT jump to unrelated docA (id: 1)!
    expect(
      editorTabMod.resolveEditorTabDocument(editor, restoredFileDesc.path, restoredFileDesc.documentId),
    ).toBeUndefined();

    const restoredDiffDesc = tabs.get("tab-2")!.descriptor as InstanceType<
      EditorModule["DiffEditorTabDescriptor"]
    >;
    expect(
      editorTabMod.resolveEditorTabDocument(
        editor,
        restoredDiffDesc.originalPath,
        restoredDiffDesc.originalDocumentId,
      ),
    ).toBeUndefined();

    // Closing tabA must close docA even though tab-1 and tab-2 carry stale documentId: 1.
    tabs.close(tabA.tabId);
    expect(editor.getDocument(fileA)).toBeUndefined();

    // Once fileB is opened, restoredFileDesc resolves strictly to docB (not docA).
    const docB = await editor.openDocument(fileB);
    expect(
      editorTabMod.resolveEditorTabDocument(editor, restoredFileDesc.path, restoredFileDesc.documentId),
    ).toBe(docB);

    uiScope.stop();
    root.dispose();
  });

  it("degrades FileEditorTabDescriptor and DiffEditorTabDescriptor with malformed deserialized OsFsPath", async () => {
    const { root, tabs } = await createEditorHarness();
    const dock = createMockDock();
    tabs.attach(dock);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({ descriptor: editorMod.FileEditorTabDescriptor, component: {} as never });
      tabs.useRenderer({ descriptor: editorMod.DiffEditorTabDescriptor, component: {} as never });
    });

    const validPath = fsMod.OsFsPath.create({ harnessId: "h_1" as HarnessId, path: "/repo/good.ts" });
    const validFileDesc = new editorMod.FileEditorTabDescriptor({
      documentId: 1,
      path: validPath,
      name: "good.ts",
    });

    const layout = {
      grid: { root: { type: "branch", data: [] }, width: 800, height: 600, orientation: "HORIZONTAL" },
      panels: {
        "tab-1": {
          id: "tab-1",
          contentComponent: "extension",
          title: "bad-relative.ts",
          params: {
            tabId: "tab-1",
            input: {
              $variants: ["harness:web:file-editor"],
              documentId: 1,
              path: {
                $variants: ["core:fs:os"],
                harnessId: "h_1",
                path: "relative/not/absolute.ts",
              },
            },
          },
        },
        "tab-2": {
          id: "tab-2",
          contentComponent: "extension",
          title: "bad-empty-harness.ts",
          params: {
            tabId: "tab-2",
            input: {
              $variants: ["harness:web:file-editor"],
              documentId: 2,
              path: {
                $variants: ["core:fs:os"],
                harnessId: "",
                path: "/repo/a.ts",
              },
            },
          },
        },
        "tab-3": {
          id: "tab-3",
          contentComponent: "extension",
          title: "bad-diff-orig.ts",
          params: {
            tabId: "tab-3",
            input: {
              $variants: ["harness:web:diff-editor"],
              documentId: 3,
              path: variantsMod.ExtensibleVariants.serialize(validPath),
              originalDocumentId: 4,
              originalPath: {
                $variants: ["core:fs:os"],
                harnessId: "h_1",
                path: "/repo/../escape.ts",
              },
            },
          },
        },
        "tab-4": {
          id: "tab-4",
          contentComponent: "extension",
          title: "good.ts",
          params: { tabId: "tab-4", input: variantsMod.ExtensibleVariants.serialize(validFileDesc) },
        },
      },
    } as unknown as SerializedDockview;

    expect(tabs.restoreFromLayout(layout, new Set())).toBe(true);
    expect(tabs.get("tab-1")?.descriptor).toBeInstanceOf(tabsInternalMod.DegradedTabDescriptor);
    expect(tabs.get("tab-2")?.descriptor).toBeInstanceOf(tabsInternalMod.DegradedTabDescriptor);
    expect(tabs.get("tab-3")?.descriptor).toBeInstanceOf(tabsInternalMod.DegradedTabDescriptor);
    expect(tabs.get("tab-4")?.descriptor).toBeInstanceOf(editorMod.FileEditorTabDescriptor);

    uiScope.stop();
    root.dispose();
  });

  it("formats cross-platform resource URIs and parses Windows drive, UNC, POSIX, and harness-fs rename URIs", async () => {
    const hLocal = "h_local" as HarnessId;
    const hRemote = "h_remote" as HarnessId;
    const execId = "ssh-box" as import("../../packages/fs/src/index.ts").FsExecutorId;

    const posixSpecial = fsMod.OsFsPath.create({
      harnessId: hLocal,
      path: "/repo/my dir/a#b?c%20.ts",
    });
    const winDrive = fsMod.OsFsPath.create({
      harnessId: hLocal,
      path: "C:\\Users\\user\\my file#1.ts",
    });
    const winUnc = fsMod.OsFsPath.create({
      harnessId: hLocal,
      path: "\\\\server\\share\\dir\\a b.ts",
    });
    const remoteExec = fsMod.OsFsPath.create({
      harnessId: hLocal,
      executorId: execId,
      path: "/app/main.ts",
    });
    const remoteHarness = fsMod.OsFsPath.create({
      harnessId: hRemote,
      path: "/app/main.ts",
    });

    expect(resourceUriMod.resourceUriForPath(posixSpecial, hLocal)).toBe(
      "file:///repo/my%20dir/a%23b%3Fc%2520.ts",
    );
    expect(resourceUriMod.resourceUriForPath(winDrive, hLocal)).toBe(
      "file:///C:/Users/user/my%20file%231.ts",
    );
    expect(resourceUriMod.resourceUriForPath(winUnc, hLocal)).toBe(
      "file://server/share/dir/a%20b.ts",
    );
    expect(resourceUriMod.resourceUriForPath(remoteExec, hLocal)).toBe(
      "harness-fs://h_local%40ssh-box/app/main.ts?harness=h_local&executor=ssh-box",
    );
    expect(resourceUriMod.resourceUriForPath(remoteHarness, hLocal)).toBe(
      "harness-fs://h_remote/app/main.ts?harness=h_remote",
    );

    class VirtualPath extends fsMod.FsPath {
      readonly basename = "virtual.txt";
      readonly display = "virtual:doc";
      override get key(): string {
        return "virtual:doc#1";
      }
    }
    const virtualPath = Object.create(VirtualPath.prototype) as InstanceType<typeof VirtualPath>;
    expect(resourceUriMod.resourceUriForPath(virtualPath, hLocal)).toBe(
      "harness-fs://virtual/virtual%3Adoc%231",
    );

    // Windows drive file:// rename URI
    const resolvedDrive = resourceUriMod.resolveRenameResourcePath(
      { scheme: "file", authority: "", path: "/c:/Users/foo/bar.ts", query: "", fragment: "" },
      winDrive,
    );
    expect(resolvedDrive).toBeInstanceOf(fsMod.OsFsPath);
    expect((resolvedDrive as InstanceType<FsModule["OsFsPath"]>).path).toBe("C:\\Users\\foo\\bar.ts");

    // Windows UNC file:// rename URI
    const resolvedUnc = resourceUriMod.resolveRenameResourcePath(
      { scheme: "file", authority: "server", path: "/share/a/b.ts", query: "", fragment: "" },
      winUnc,
    );
    expect(resolvedUnc).toBeInstanceOf(fsMod.OsFsPath);
    expect((resolvedUnc as InstanceType<FsModule["OsFsPath"]>).path).toBe("\\\\server\\share\\a\\b.ts");

    // POSIX file:// rename URI
    const resolvedPosix = resourceUriMod.resolveRenameResourcePath(
      { scheme: "file", authority: "", path: "/repo/next.ts", query: "", fragment: "" },
      posixSpecial,
    );
    expect((resolvedPosix as InstanceType<FsModule["OsFsPath"]>).path).toBe("/repo/next.ts");

    // harness-fs:// rename URIs (POSIX, Windows drive, UNC, malformed authority)
    const resolvedRemote = resourceUriMod.resolveRenameResourcePath(
      {
        scheme: "harness-fs",
        authority: "h_local%40ssh-box",
        path: "/app/other.ts",
        query: "harness=h_local&executor=ssh-box",
        fragment: "",
      },
      remoteExec,
    ) as InstanceType<FsModule["OsFsPath"]>;
    expect(resolvedRemote.harnessId).toBe(hLocal);
    expect(resolvedRemote.executorId).toBe(execId);
    expect(resolvedRemote.path).toBe("/app/other.ts");

    const resolvedRemoteWin = resourceUriMod.resolveRenameResourcePath({
      scheme: "harness-fs",
      authority: "h_remote",
      path: "/d:/proj/file.ts",
      query: "harness=h_remote",
      fragment: "",
    }) as InstanceType<FsModule["OsFsPath"]>;
    expect(resolvedRemoteWin.path).toBe("D:\\proj\\file.ts");

    expect(
      resourceUriMod.resolveRenameResourcePath({
        scheme: "harness-fs",
        authority: "%E0%A4%A",
        path: "/app/a.ts",
        query: "",
        fragment: "",
      }),
    ).toBeUndefined();

    // Path traversal rejected across both / and \
    expect(() =>
      resourceUriMod.resolveRenameResourcePath(
        { scheme: "file", authority: "", path: "/c:/Users/user/../../secret.ts", query: "", fragment: "" },
        winDrive,
      ),
    ).toThrow("Invalid rename path");
    expect(() =>
      resourceUriMod.resolveRenameResourcePath(
        { scheme: "file", authority: "server", path: "/share/a\\..\\b.ts", query: "", fragment: "" },
        winUnc,
      ),
    ).toThrow("Invalid rename path");

    // Windows separators in inferLanguage
    expect(editorMod.inferLanguage("C:\\repo\\Dockerfile")).toBe("dockerfile");
    expect(editorMod.inferLanguage("\\\\server\\share\\src\\main.ts")).toBe("typescript");
  });

  it("updates diff editor default title on rename, preserves custom title, and honors canonical result.path", async () => {
    const { root, editor, tabs, memFs, idb } = await createEditorHarness();
    const dock = createMockDock();
    tabs.attach(dock);
    const uiScope = vue.effectScope();
    uiScope.run(() => {
      tabs.useRenderer({ descriptor: editorMod.FileEditorTabDescriptor, component: {} as never });
      tabs.useRenderer({ descriptor: editorMod.DiffEditorTabDescriptor, component: {} as never });
    });

    const h1 = "h_diff" as HarnessId;
    const srcDir = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/src" });
    const requestedDir = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/next" });
    const canonicalDir = fsMod.OsFsPath.create({ harnessId: h1, path: "/repo/canonical" });
    const fileA = srcDir.join("a.ts");
    const fileB = srcDir.join("b.ts");
    const fileC = srcDir.join("c.ts");
    const fileUnopened = srcDir.join("unopened.ts");

    memFs.setFile(fileA, "a");
    memFs.setFile(fileB, "b");
    memFs.setFile(fileC, "c");

    const seed = new draftStoreMod.EditorDraftStore({ indexedDB: idb, debounceMs: 0 });
    await seed.saveNow({
      key: fileUnopened.key,
      path: variantsMod.ExtensibleVariants.serialize(fileUnopened),
      content: "draft",
      savedContent: "orig",
      mtimeMs: 100,
      updatedAt: 100,
    });
    seed.dispose();

    await editorMod.openDiffEditorTab(tabs, editor, { original: fileA, modified: fileB });
    await editorMod.openDiffEditorTab(tabs, editor, {
      original: fileC,
      modified: fileB,
      title: "Custom Comparison",
    });

    const defaultDiffTab = [...tabs.tabs.values()].find(
      (t) =>
        t.descriptor instanceof editorMod.DiffEditorTabDescriptor &&
        t.descriptor.name === undefined,
    )!;
    const customDiffTab = [...tabs.tabs.values()].find(
      (t) =>
        t.descriptor instanceof editorMod.DiffEditorTabDescriptor &&
        t.descriptor.name === "Custom Comparison",
    )!;

    expect(defaultDiffTab.title).toBe("a.ts ↔ b.ts");
    expect(defaultDiffTab.resource).toEqual({ uri: "file:///repo/src/b.ts" });
    expect(customDiffTab.title).toBe("Custom Comparison");

    // Rename single file b.ts -> renamed.ts: default diff tab title updates dynamically, custom title stays.
    const renamedB = srcDir.join("renamed.ts");
    await editor.renamePath(fileB, renamedB);
    await Promise.resolve();
    expect(defaultDiffTab.descriptor.defaultTitle).toBe("a.ts ↔ renamed.ts");
    expect(defaultDiffTab.title).toBe("a.ts ↔ renamed.ts");
    expect(customDiffTab.title).toBe("Custom Comparison");

    // Simulate fs.rename returning a canonical result.path distinct from `to`.
    const originalRename = memFs.provider.rename!.bind(memFs.provider);
    memFs.provider.rename = async (from, _to, options) => {
      const res = await originalRename(from, canonicalDir, options);
      return { ...res, path: canonicalDir };
    };

    await editor.renamePath(srcDir, requestedDir);

    const canonicalA = canonicalDir.join("a.ts");
    const canonicalB = canonicalDir.join("renamed.ts");
    const canonicalUnopened = canonicalDir.join("unopened.ts");

    expect(editor.getDocument(canonicalA)).toBeDefined();
    expect(editor.getDocument(canonicalB)).toBeDefined();
    const migratedDiffDesc = defaultDiffTab.descriptor as InstanceType<
      EditorModule["DiffEditorTabDescriptor"]
    >;
    expect(migratedDiffDesc.path?.equals(canonicalB)).toBe(true);
    expect(migratedDiffDesc.originalPath?.equals(canonicalA)).toBe(true);

    const checkStore = new draftStoreMod.EditorDraftStore({ indexedDB: idb, debounceMs: 0 });
    expect(await checkStore.load(fileUnopened.key)).toBeUndefined();
    expect((await checkStore.load(canonicalUnopened.key))?.content).toBe("draft");
    checkStore.dispose();

    uiScope.stop();
    root.dispose();
  });
});
