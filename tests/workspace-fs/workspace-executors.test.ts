import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FsExecutorId } from "../../packages/fs/src/index.ts";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import type { Workspace, WorkspaceId } from "../../packages/workspace-catalog/src/types.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type BrandMod = typeof import("../../packages/brand/src/index.ts");
type DiMod = typeof import("../../packages/di/src/index.ts");
type FsMod = typeof import("../../packages/fs/src/index.ts");
type IdentityMod = typeof import("../../packages/harness-identity/src/index.ts");
type SqliteMod = typeof import("../../packages/sqlite/src/index.ts");
type CatalogMod = typeof import("../../packages/workspace-catalog/src/index.ts");
type ExecutorMgrMod = typeof import("../../packages/executor-manager/src/index.ts");
type CwdMod = typeof import("../../packages/cwd/src/index.ts");
type SessionMgrMod = typeof import("../../packages/session-manager/src/index.ts");
type SessionDigestMod = typeof import("../../packages/session-digest/src/index.ts");
type SessionDigestTypesMod = typeof import("../../packages/session-digest/src/types.ts");
type WebScopeMod = typeof import("../../apps/web/src/server/scope.ts");
type RpcMod = typeof import("../../packages/rpc/src/index.ts");
type StateSyncMod = typeof import("../../packages/state-sync/src/index.ts");
type StorageUiMod = typeof import("../../packages/ui-storage/src/index.ts");
type SessionsUiMod = typeof import("../../packages/session-manager/src/ui/index.ts");
type WorkspaceUiMod = typeof import("../../packages/ui-workspace/src/index.ts");
type WsFsMod = typeof import("../../packages/workspace-fs/src/index.ts");

function stubService<C extends new (...args: never[]) => unknown>(
  base: C,
  factory: () => unknown,
): C {
  function Stub() {
    return factory();
  }
  Object.setPrototypeOf(Stub.prototype, base.prototype);
  Object.setPrototypeOf(Stub, base);
  return Stub as unknown as C;
}

describe("Workspace.executors unified model", () => {
  let harness: HarnessModules;
  let brandMod: BrandMod;
  let di: DiMod;
  let fsMod: FsMod;
  let identityMod: IdentityMod;
  let sqliteMod: SqliteMod;
  let catalogMod: CatalogMod;
  let executorMgrMod: ExecutorMgrMod;
  let cwdMod: CwdMod;
  let sessionMgrMod: SessionMgrMod;
  let sessionDigestMod: SessionDigestMod;
  let sessionDigestTypesMod: SessionDigestTypesMod;
  let webScopeMod: WebScopeMod;
  let rpcMod: RpcMod;
  let stateSyncMod: StateSyncMod;
  let storageUiMod: StorageUiMod;
  let sessionsUiMod: SessionsUiMod;
  let workspaceUiMod: WorkspaceUiMod;
  let wsFsMod: WsFsMod;
  let vue: typeof import("vue");

  const scopes: Array<{ dispose(): void }> = [];
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  beforeAll(async () => {
    harness = await createHarnessModules();
    [
      brandMod,
      di,
      fsMod,
      identityMod,
      sqliteMod,
      catalogMod,
      executorMgrMod,
      cwdMod,
      sessionMgrMod,
      sessionDigestMod,
      sessionDigestTypesMod,
      webScopeMod,
      rpcMod,
      stateSyncMod,
      storageUiMod,
      sessionsUiMod,
      workspaceUiMod,
      wsFsMod,
      vue,
    ] = await Promise.all([
      harness.load<BrandMod>("/packages/brand/src/index.ts"),
      harness.load<DiMod>("/packages/di/src/index.ts"),
      harness.load<FsMod>("/packages/fs/src/index.ts"),
      harness.load<IdentityMod>("/packages/harness-identity/src/index.ts"),
      harness.load<SqliteMod>("/packages/sqlite/src/index.ts"),
      harness.load<CatalogMod>("/packages/workspace-catalog/src/index.ts"),
      harness.load<ExecutorMgrMod>("/packages/executor-manager/src/index.ts"),
      harness.load<CwdMod>("/packages/cwd/src/index.ts"),
      harness.load<SessionMgrMod>("/packages/session-manager/src/index.ts"),
      harness.load<SessionDigestMod>("/packages/session-digest/src/index.ts"),
      harness.load<SessionDigestTypesMod>("/packages/session-digest/src/types.ts"),
      harness.load<WebScopeMod>("/apps/web/src/server/scope.ts"),
      harness.load<RpcMod>("/packages/rpc/src/index.ts"),
      harness.load<StateSyncMod>("/packages/state-sync/src/index.ts"),
      harness.load<StorageUiMod>("/packages/ui-storage/src/index.ts"),
      harness.load<SessionsUiMod>("/packages/session-manager/src/ui/index.ts"),
      harness.load<WorkspaceUiMod>("/packages/ui-workspace/src/index.ts"),
      harness.load<WsFsMod>("/packages/workspace-fs/src/index.ts"),
      harness.load<typeof import("vue")>("/node_modules/vue/dist/vue.runtime.esm-bundler.js"),
    ]);
  }, 30_000);

  afterEach(async () => {
    while (scopes.length > 0) {
      scopes.pop()?.dispose();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("validates createWorkspaceSchema invariants and persists Workspace.executors through SQLite", async () => {
    const dir = makeTempDir("ws-exec-schema-");
    const dbPath = join(dir, "catalog.db");
    const selfId = brandMod.brand<HarnessId>("h_self");
    const foreignId = brandMod.brand<HarnessId>("h_other");
    const devExec = brandMod.brand<FsExecutorId>("ssh:dev");
    const gpuExec = brandMod.brand<FsExecutorId>("ssh:gpu");

    const schema = catalogMod.createWorkspaceSchema(selfId);
    const localA = fsMod.OsFsPath.create({ harnessId: selfId, path: "/local/a" });
    const localB = fsMod.OsFsPath.create({ harnessId: selfId, path: "/local/b" });
    const devA = fsMod.OsFsPath.create({ harnessId: selfId, executorId: devExec, path: "/srv/dev-a" });
    const devB = fsMod.OsFsPath.create({ harnessId: selfId, executorId: devExec, path: "/srv/dev-b" });
    const gpuA = fsMod.OsFsPath.create({ harnessId: selfId, executorId: gpuExec, path: "/srv/gpu" });
    const foreignLocal = fsMod.OsFsPath.create({ harnessId: foreignId, path: "/foreign" });

    // Valid multi-executor workspace with prefix and multiple folders per executor.
    const valid = schema.parse({
      id: "ws-valid",
      name: "Valid",
      executors: [
        { folders: [localA, localB] },
        { executorId: devExec, prefix: "devbox", folders: [devA, devB] },
      ],
    });
    expect(catalogMod.workspaceFolders(valid).map((f) => f.path)).toEqual([
      "/local/a",
      "/local/b",
      "/srv/dev-a",
      "/srv/dev-b",
    ]);

    // Accept empty executors array (0-executor workspace).
    const emptyWs = schema.parse({ id: "w1", name: "Empty", executors: [] });
    expect(emptyWs.executors).toEqual([]);
    expect(catalogMod.workspaceFolders(emptyWs)).toEqual([]);

    // Reject executor with empty folders.
    expect(() =>
      schema.parse({ id: "w2", name: "EmptyFolders", executors: [{ folders: [] }] }),
    ).toThrow();

    // Reject duplicate local executors.
    expect(() =>
      schema.parse({
        id: "w3",
        name: "DupLocal",
        executors: [{ folders: [localA] }, { folders: [localB] }],
      }),
    ).toThrow(/Duplicate workspace executor/);

    // Reject duplicate remote executors.
    expect(() =>
      schema.parse({
        id: "w4",
        name: "DupRemote",
        executors: [
          { executorId: devExec, folders: [devA] },
          { executorId: devExec, folders: [devB] },
        ],
      }),
    ).toThrow(/Duplicate workspace executor/);

    // Reject folder executorId mismatch (remote folder in local executor).
    expect(() =>
      schema.parse({
        id: "w5",
        name: "Mismatch1",
        executors: [{ folders: [devA] }],
      }),
    ).toThrow(/does not match/);

    // Reject folder executorId mismatch (local folder in remote executor).
    expect(() =>
      schema.parse({
        id: "w6",
        name: "Mismatch2",
        executors: [{ executorId: devExec, folders: [localA] }],
      }),
    ).toThrow(/does not match/);

    // Reject folder executorId mismatch (wrong remote executorId).
    expect(() =>
      schema.parse({
        id: "w7",
        name: "Mismatch3",
        executors: [{ executorId: devExec, folders: [gpuA] }],
      }),
    ).toThrow(/does not match/);

    // Reject foreign harnessId.
    expect(() =>
      schema.parse({
        id: "w8",
        name: "Foreign",
        executors: [{ folders: [foreignLocal] }],
      }),
    ).toThrow(/does not match/);

    // Round-trip through WorkspaceCatalog + SQLite.
    const s1 = di.Scope.createRoot({ id: "ws-exec-s1" });
    scopes.push(s1);
    s1.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
      identityMod.HarnessIdentityService,
      catalogMod.WorkspaceCatalog,
    ]);
    await s1.ready();
    const realSelf = s1.get(identityMod.HarnessIdentityService).id;
    const savedLocal = fsMod.OsFsPath.create({ harnessId: realSelf, path: "/local/main" });
    const savedRemote1 = fsMod.OsFsPath.create({
      harnessId: realSelf,
      executorId: devExec,
      path: "/remote/primary",
    });
    const savedRemote2 = fsMod.OsFsPath.create({
      harnessId: realSelf,
      executorId: devExec,
      path: "/remote/secondary",
    });
    s1.get(catalogMod.WorkspaceCatalog).host.items.push(
      {
        id: brandMod.brand<WorkspaceId>("ws-roundtrip"),
        name: "Roundtrip",
        executors: [
          { folders: [savedLocal] },
          { executorId: devExec, prefix: "box", folders: [savedRemote1, savedRemote2] },
        ],
      },
      {
        id: brandMod.brand<WorkspaceId>("ws-empty"),
        name: "Empty",
        executors: [],
      },
    );
    await s1.get(sqliteMod.SqliteService).flush();
    await s1.get(sqliteMod.SqliteService).close();
    s1.dispose();

    const s2 = di.Scope.createRoot({ id: "ws-exec-s2" });
    scopes.push(s2);
    s2.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
      identityMod.HarnessIdentityService,
      catalogMod.WorkspaceCatalog,
    ]);
    await s2.ready();
    const loaded = s2.get(catalogMod.WorkspaceCatalog).items;
    expect(loaded).toHaveLength(2);
    expect(loaded[0]!.executors).toHaveLength(2);
    expect(loaded[0]!.executors[0]!.executorId).toBeUndefined();
    expect(loaded[0]!.executors[0]!.folders[0]!.equals(savedLocal)).toBe(true);
    expect(loaded[0]!.executors[1]!.executorId).toBe(devExec);
    expect(loaded[0]!.executors[1]!.prefix).toBe("box");
    expect(loaded[0]!.executors[1]!.folders.map((f) => f.path)).toEqual([
      "/remote/primary",
      "/remote/secondary",
    ]);
    expect(loaded[1]!.id).toBe("ws-empty");
    expect(loaded[1]!.executors).toEqual([]);
    await s2.get(sqliteMod.SqliteService).close();
  });

  it("derives CwdService, ExecutorTarget, and ExecutorTargets from Workspace.executors in web server scope", async () => {
    const dataDir = makeTempDir("ws-exec-web-");
    vi.stubEnv("HARNESS_DATA_DIR", dataDir);
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);

    const server = webScopeMod.createServerScope();
    scopes.push(server);
    await server.ready();

    const selfId = server.get(identityMod.HarnessIdentityService).id;
    const devExec = brandMod.brand<FsExecutorId>("ssh:dev");
    const catalog = server.get(catalogMod.WorkspaceCatalog);
    const digests = server.get(sessionDigestMod.SessionDigestStore);
    const sessions = server.get(sessionMgrMod.SessionManager);

    const localA = fsMod.OsFsPath.create({ harnessId: selfId, path: "/local/a" });
    const localB = fsMod.OsFsPath.create({ harnessId: selfId, path: "/local/b" });
    const remoteA = fsMod.OsFsPath.create({ harnessId: selfId, executorId: devExec, path: "/srv/a" });
    const remoteB = fsMod.OsFsPath.create({ harnessId: selfId, executorId: devExec, path: "/srv/b" });

    const wsLocalId = brandMod.brand<WorkspaceId>("ws-local-only");
    const wsRemoteId = brandMod.brand<WorkspaceId>("ws-remote-single");
    const wsMultiId = brandMod.brand<WorkspaceId>("ws-multi");
    const wsEmptyId = brandMod.brand<WorkspaceId>("ws-empty-exec");

    catalog.host.items.push(
      {
        id: wsLocalId,
        name: "Local Only",
        executors: [{ folders: [localA, localB] }],
      },
      {
        id: wsRemoteId,
        name: "Remote Single",
        executors: [{ executorId: devExec, folders: [remoteA, remoteB] }],
      },
      {
        id: wsMultiId,
        name: "Multi",
        executors: [
          { folders: [localA, localB] },
          { executorId: devExec, prefix: "gpu", folders: [remoteA, remoteB] },
        ],
      },
      {
        id: wsEmptyId,
        name: "No Executors",
        executors: [],
      },
    );

    const createForWorkspace = async (sessionName: string, workspaceId: WorkspaceId) => {
      const sessionId = brandMod.brand<import("../../packages/session-manager/src/types.ts").SessionId>(
        sessionName,
      );
      digests.get(sessionId).set(sessionDigestTypesMod.sessionWorkspaceIdField, workspaceId);
      await sessions.create({ id: sessionId, draft: true });
      const sScope = sessions.sessions.get(sessionId)!.scope;
      await sScope.ready();
      return sScope;
    };

    // 1. Single local executor -> CwdService only, no ExecutorTarget/ExecutorTargets.
    const localSession = await createForWorkspace("sess-local", wsLocalId);
    expect(localSession.get(cwdMod.CwdService).cwd).toBe("/local/a");
    expect(localSession.getOptional(executorMgrMod.ExecutorTarget)).toBeUndefined();
    expect(localSession.getOptional(executorMgrMod.ExecutorTargets)).toBeUndefined();

    // 2. Single remote executor with 2 folders -> 1 ExecutorTarget using folders[0].path.
    const remoteSession = await createForWorkspace("sess-remote", wsRemoteId);
    const singleTarget = remoteSession.getOptional(executorMgrMod.ExecutorTarget);
    const singleTargets = remoteSession.getOptional(executorMgrMod.ExecutorTargets);
    expect(singleTarget?.executorId).toBe("ssh:dev");
    expect(singleTarget?.cwd).toBe("/srv/a");
    expect(singleTargets?.targets).toHaveLength(1);
    expect(singleTargets?.targets[0]?.cwd).toBe("/srv/a");

    // 3. Multi-executor workspace -> CwdService = local folders[0], ExecutorTargets has 2 targets with prefix.
    const multiSession = await createForWorkspace("sess-multi", wsMultiId);
    expect(multiSession.get(cwdMod.CwdService).cwd).toBe("/local/a");
    expect(multiSession.getOptional(executorMgrMod.ExecutorTarget)).toBeUndefined();
    const multiTargets = multiSession.getOptional(executorMgrMod.ExecutorTargets);
    expect(multiTargets?.targets).toHaveLength(2);
    expect(multiTargets?.targets[0]).toMatchObject({
      executorId: "local",
      cwd: "/local/a",
      prefix: undefined,
    });
    expect(multiTargets?.targets[1]).toMatchObject({
      executorId: "ssh:dev",
      cwd: "/srv/a",
      prefix: "gpu",
    });

    // 4. 0-executor workspace -> falls back cleanly with no ExecutorTarget/ExecutorTargets.
    const emptySession = await createForWorkspace("sess-empty", wsEmptyId);
    expect(emptySession.get(cwdMod.CwdService).cwd).toBeTruthy();
    expect(emptySession.getOptional(executorMgrMod.ExecutorTarget)).toBeUndefined();
    expect(emptySession.getOptional(executorMgrMod.ExecutorTargets)).toBeUndefined();

    await server.get(sqliteMod.SqliteService).close();
  });

  it("manages executors and folders cleanly via UiWorkspaceManagerService methods", async () => {
    const selfId = brandMod.brand<HarnessId>("h_ui");
    const devExec = brandMod.brand<FsExecutorId>("ssh:dev");
    const gpuExec = brandMod.brand<FsExecutorId>("ssh:gpu");

    const localA = fsMod.OsFsPath.create({ harnessId: selfId, path: "/local/a" });
    const localB = fsMod.OsFsPath.create({ harnessId: selfId, path: "/local/b" });
    const localC = fsMod.OsFsPath.create({ harnessId: selfId, path: "/local/c" });
    const devA = fsMod.OsFsPath.create({ harnessId: selfId, executorId: devExec, path: "/srv/dev-a" });
    const devB = fsMod.OsFsPath.create({ harnessId: selfId, executorId: devExec, path: "/srv/dev-b" });
    const gpuA = fsMod.OsFsPath.create({ harnessId: selfId, executorId: gpuExec, path: "/srv/gpu-a" });

    const items = vue.reactive<Workspace[]>([]);
    const uiScope = di.Scope.createRoot({ id: "ui-exec-mutations" });
    scopes.push(uiScope);
    uiScope.provideAll([
      [
        rpcMod.RpcClientService,
        stubService(rpcMod.RpcClientService, () => ({
          use: (contract: unknown) => {
            if (contract === wsFsMod.WorkspaceBrowseRpcContract) {
              return {
                readDir: async () => ({ ok: true, value: { entries: [], truncated: false } }),
                searchFiles: async () => ({ ok: true, value: { items: [], truncated: false } }),
                setSessionRoots: async () => undefined,
              };
            }
            throw new Error("unexpected rpc");
          },
        })),
      ],
      [
        stateSyncMod.StateSyncClientService,
        stubService(stateSyncMod.StateSyncClientService, () => ({
          use: () => ({ items: { items, synced: true } }),
        })),
      ],
      [
        storageUiMod.UiStorageService,
        stubService(storageUiMod.UiStorageService, () => ({
          use: () => vue.reactive({ activeWorkspaceId: "", lastPickerParent: "" }),
        })),
      ],
      [
        sessionsUiMod.UiSessionManagerService,
        stubService(sessionsUiMod.UiSessionManagerService, () => ({ current: vue.shallowRef(null) })),
      ],
      workspaceUiMod.UiWorkspaceManagerService,
    ]);
    await uiScope.ready();

    const svc = uiScope.get(workspaceUiMod.UiWorkspaceManagerService);

    // createWorkspace({ folders }) groups by executorId preserving first-seen executor order.
    const ws = svc.createWorkspace({ name: "Grouped", folders: [localA, devA, localB] });
    expect(ws.executors).toHaveLength(2);
    expect(ws.executors[0]!.executorId).toBeUndefined();
    expect(ws.executors[0]!.folders.map((f) => f.path)).toEqual(["/local/a", "/local/b"]);
    expect(ws.executors[1]!.executorId).toBe(devExec);
    expect(ws.executors[1]!.folders.map((f) => f.path)).toEqual(["/srv/dev-a"]);

    // addFolder appends into existing executor group and creates new group for new executorId.
    const wsSvc = svc.scope(ws.id).get(workspaceUiMod.UiWorkspaceService);
    expect(wsSvc.addFolder(devB)).toBe(true);
    expect(wsSvc.addFolder(devB)).toBe(false); // duplicate rejected
    expect(wsSvc.addFolder(gpuA)).toBe(true);
    expect(svc.getWorkspace(ws.id)!.executors.map((e) => e.executorId)).toEqual([
      undefined,
      devExec,
      gpuExec,
    ]);
    expect(svc.getWorkspace(ws.id)!.executors[1]!.folders.map((f) => f.path)).toEqual([
      "/srv/dev-a",
      "/srv/dev-b",
    ]);

    // updateWorkspace validates name, defaultPresetId, and executors atomically.
    expect(svc.updateWorkspace(brandMod.brand<WorkspaceId>("missing"), { name: "Nope" })).toBe(false);
    expect(svc.updateWorkspace(ws.id, { name: "   " })).toBe(false);
    expect(svc.updateWorkspace(ws.id, { name: "  Renamed  ", defaultPresetId: "  preset-1  " })).toBe(true);
    expect(svc.getWorkspace(ws.id)!.name).toBe("Renamed");
    expect(svc.getWorkspace(ws.id)!.defaultPresetId).toBe("preset-1");
    expect(svc.updateWorkspace(ws.id, { defaultPresetId: "   " })).toBe(true);
    expect(svc.getWorkspace(ws.id)!.defaultPresetId).toBeUndefined();

    // updateWorkspace replaces folders in place and rejects invalid executor patches.
    expect(
      svc.updateWorkspace(ws.id, {
        executors: [
          { folders: [localA, devA] }, // folder executorId mismatch
          { executorId: devExec, folders: [devA, devB] },
          { executorId: gpuExec, folders: [gpuA] },
        ],
      }),
    ).toBe(false);
    expect(
      svc.updateWorkspace(ws.id, {
        executors: [
          { folders: [localA, localA] }, // duplicate folder
        ],
      }),
    ).toBe(false);
    expect(
      svc.updateWorkspace(ws.id, {
        executors: [
          { executorId: devExec, folders: [devA] },
          { executorId: devExec, folders: [devB] }, // duplicate executorId
        ],
      }),
    ).toBe(false);
    expect(
      svc.updateWorkspace(ws.id, {
        executors: [{ executorId: devExec, folders: [] }], // empty folders
      }),
    ).toBe(false);
    expect(
      svc.updateWorkspace(ws.id, {
        name: "ShouldNotApply",
        executors: [{ executorId: devExec, folders: [] }],
      }),
    ).toBe(false);
    expect(svc.getWorkspace(ws.id)!.name).toBe("Renamed");

    // Replace folder, trim/clear prefix, reorder folders and executors via updateWorkspace.
    expect(
      svc.updateWorkspace(ws.id, {
        executors: [
          { folders: [localA, localC] },
          { executorId: devExec, prefix: "  devbox  ", folders: [devB, devA] },
          { executorId: gpuExec, folders: [gpuA] },
        ],
      }),
    ).toBe(true);
    expect(svc.getWorkspace(ws.id)!.executors[0]!.folders.map((f) => f.path)).toEqual([
      "/local/a",
      "/local/c",
    ]);
    expect(svc.getWorkspace(ws.id)!.executors[1]!.prefix).toBe("devbox");
    expect(svc.getWorkspace(ws.id)!.executors[1]!.folders.map((f) => f.path)).toEqual([
      "/srv/dev-b",
      "/srv/dev-a",
    ]);
    expect(
      svc.updateWorkspace(ws.id, {
        executors: [
          { executorId: gpuExec, folders: [gpuA] },
          { executorId: devExec, prefix: "   ", folders: [devB, devA] },
          { folders: [localA, localC] },
        ],
      }),
    ).toBe(true);
    expect(svc.getWorkspace(ws.id)!.executors.map((e) => e.executorId)).toEqual([
      gpuExec,
      devExec,
      undefined,
    ]);
    expect(svc.getWorkspace(ws.id)!.executors[1]!.prefix).toBeUndefined();

    // duplicateWorkspace preserves executors, prefixes, and folders.
    expect(
      svc.updateWorkspace(ws.id, {
        executors: svc.getWorkspace(ws.id)!.executors.map((e) =>
          e.executorId === devExec ? { ...e, prefix: "dev" } : e,
        ),
      }),
    ).toBe(true);
    const copy = svc.duplicateWorkspace(ws.id)!;
    expect(copy.id).not.toBe(ws.id);
    expect(copy.executors.map((e) => ({ id: e.executorId, prefix: e.prefix, paths: e.folders.map((f) => f.path) }))).toEqual([
      { id: gpuExec, prefix: undefined, paths: ["/srv/gpu-a"] },
      { id: devExec, prefix: "dev", paths: ["/srv/dev-b", "/srv/dev-a"] },
      { id: undefined, prefix: undefined, paths: ["/local/a", "/local/c"] },
    ]);

    // removeFolder and updateWorkspace({ executors }) allow adding/removing down to [].
    wsSvc.removeFolder(gpuA);
    expect(svc.getWorkspace(ws.id)!.executors.map((e) => e.executorId)).toEqual([devExec, undefined]);
    expect(
      svc.updateWorkspace(ws.id, {
        executors: [
          ...svc.getWorkspace(ws.id)!.executors,
          { executorId: gpuExec, prefix: "gpu", folders: [gpuA] },
        ],
      }),
    ).toBe(true);
    expect(
      svc.updateWorkspace(ws.id, {
        executors: svc.getWorkspace(ws.id)!.executors.filter((e) => e.executorId === undefined),
      }),
    ).toBe(true);
    wsSvc.removeFolder(localC);
    wsSvc.removeFolder(localA); // removing last folder drops the last executor
    expect(svc.getWorkspace(ws.id)!.executors).toEqual([]);
    expect(svc.updateWorkspace(ws.id, { executors: [{ executorId: devExec, folders: [devA] }] })).toBe(true);
    expect(svc.updateWorkspace(ws.id, { executors: [] })).toBe(true);
    expect(svc.getWorkspace(ws.id)!.executors).toEqual([]);

    // createWorkspace and duplicateWorkspace support 0 executors.
    const emptyWs = svc.createWorkspace({ name: "Empty", executors: [] });
    expect(emptyWs.executors).toEqual([]);
    expect(svc.createWorkspace({ name: "EmptyFolders", folders: [] }).executors).toEqual([]);
    const emptyCopy = svc.duplicateWorkspace(emptyWs.id)!;
    expect(emptyCopy.executors).toEqual([]);
  });
});
