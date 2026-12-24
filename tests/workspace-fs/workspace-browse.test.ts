import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import type { FsExecutorId } from "../../packages/fs/src/index.ts";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import type { Workspace, WorkspaceId } from "../../packages/workspace-catalog/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

const reactivityEntry = resolve(process.cwd(), "apps/web/src/reactivity.ts");

type BrandMod = typeof import("../../packages/brand/src/index.ts");
type DiMod = typeof import("../../packages/di/src/index.ts");
type FsMod = typeof import("../../packages/fs/src/index.ts");
type FsNodeMod = typeof import("../../packages/fs-node/src/index.ts");
type FsNodeSetupsMod = typeof import("../../packages/fs-node/src/setups.ts");
type IdentityMod = typeof import("../../packages/harness-identity/src/index.ts");
type RpcMod = typeof import("../../packages/rpc/src/index.ts");
type DigestMod = typeof import("../../packages/session-digest/src/index.ts");
type SqliteMod = typeof import("../../packages/sqlite/src/index.ts");
type StateSyncMod = typeof import("../../packages/state-sync/src/index.ts");
type TransportMod = typeof import("../../packages/transport/src/index.ts");
type GatewayUiMod = typeof import("../../packages/gateway/src/ui/index.ts");
type SessionsUiMod = typeof import("../../packages/session-manager/src/ui/index.ts");
type StorageUiMod = typeof import("../../packages/ui-storage/src/index.ts");
type WorkspaceUiMod = typeof import("../../packages/ui-workspace/src/index.ts");
type VscodeWsMod = typeof import("../../packages/vscode-workspace-compat/src/index.ts");
type CatalogMod = typeof import("../../packages/workspace-catalog/src/index.ts");
type WsFsMod = typeof import("../../packages/workspace-fs/src/index.ts");
type WsFsExecutorMod = typeof import("../../packages/workspace-fs/src/executor/index.ts");
type WsFsPickerContractMod = typeof import("../../packages/workspace-fs/src/file-picker-contract.ts");
type WsFsSetupsMod = typeof import("../../packages/workspace-fs/src/setups.ts");
type WsFsUiMod = typeof import("../../packages/workspace-fs/src/root.ts");
type AcpServerMod = typeof import("../../packages/acp-server/src/server.ts");
type ContextInjectionMod = typeof import("../../packages/context-injection/src/index.ts");
type SessionInstructionsMod = typeof import("../../packages/session-instructions/src/index.ts");
type SessionInstructionsSetupsMod = typeof import("../../packages/session-instructions/src/setups.ts");
type SessionDigestTypesMod = typeof import("../../packages/session-digest/src/types.ts");
type SessionManagerMod = typeof import("../../packages/session-manager/src/index.ts");
type AgentPresetMod = typeof import("../../packages/agent-preset/src/index.ts");
type ModelProviderMod = typeof import("../../packages/model-provider/src/index.ts");
type McpMod = typeof import("../../packages/mcp/src/index.ts");
type ExecutorContractMod = typeof import("../../packages/executor-manager/src/contract.ts");
type ExplorerServiceMod = typeof import("../../packages/ui-explorer/src/service.ts");
type ScmPathMod = typeof import("../../packages/ui-scm/src/resource-path.ts");
type SecondarySidebarUiMod = typeof import("../../packages/ui-secondary-sidebar/src/index.ts");
type VueMod = typeof import("../../apps/web/src/reactivity.ts");

let harness: HarnessModules;
let brandMod: BrandMod;
let di: DiMod;
let fsMod: FsMod;
let fsNodeMod: FsNodeMod;
let fsNodeSetupsMod: FsNodeSetupsMod;
let identityMod: IdentityMod;
let rpcMod: RpcMod;
let digestMod: DigestMod;
let sqliteMod: SqliteMod;
let stateSyncMod: StateSyncMod;
let transportMod: TransportMod;
let gatewayUiMod: GatewayUiMod;
let sessionsUiMod: SessionsUiMod;
let storageUiMod: StorageUiMod;
let workspaceUiMod: WorkspaceUiMod;
let vscodeWsMod: VscodeWsMod;
let catalogMod: CatalogMod;
let wsFsMod: WsFsMod;
let wsFsExecutorMod: WsFsExecutorMod;
let wsFsPickerContractMod: WsFsPickerContractMod;
let wsFsSetupsMod: WsFsSetupsMod;
let wsFsUiMod: WsFsUiMod;
let acpServerMod: AcpServerMod;
let contextInjectionMod: ContextInjectionMod;
let sessionInstructionsMod: SessionInstructionsMod;
let sessionInstructionsSetupsMod: SessionInstructionsSetupsMod;
let sessionDigestTypesMod: SessionDigestTypesMod;
let sessionManagerMod: SessionManagerMod;
let agentPresetMod: AgentPresetMod;
let modelProviderMod: ModelProviderMod;
let mcpMod: McpMod;
let executorContractMod: ExecutorContractMod;
let explorerServiceMod: ExplorerServiceMod;
let scmPathMod: ScmPathMod;
let secondarySidebarUiMod: SecondarySidebarUiMod;
let vue: VueMod;
let InMemoryTransportClient: new (
  server: InstanceType<TransportMod["RootServerTransport"]>,
) => InstanceType<TransportMod["TransportClient"]>;

describe("PR 5 workspace-catalog, workspace-fs, and downstream convergence", () => {
  const dirs: string[] = [];
  const scopes: ReturnType<DiMod["Scope"]["createRoot"]>[] = [];

  beforeAll(async () => {
    harness = await createHarnessModules({
      aliases: [{ find: /^reactivity$/, replacement: reactivityEntry }],
    });
    [
      brandMod,
      di,
      fsMod,
      fsNodeMod,
      fsNodeSetupsMod,
      identityMod,
      rpcMod,
      digestMod,
      sqliteMod,
      stateSyncMod,
      transportMod,
      gatewayUiMod,
      sessionsUiMod,
      storageUiMod,
      workspaceUiMod,
      vscodeWsMod,
      catalogMod,
      wsFsMod,
      wsFsExecutorMod,
      wsFsPickerContractMod,
      wsFsSetupsMod,
      wsFsUiMod,
      acpServerMod,
      contextInjectionMod,
      sessionInstructionsMod,
      sessionInstructionsSetupsMod,
      sessionDigestTypesMod,
      sessionManagerMod,
      agentPresetMod,
      modelProviderMod,
      mcpMod,
      executorContractMod,
      explorerServiceMod,
      scmPathMod,
      secondarySidebarUiMod,
      vue,
    ] = await Promise.all([
      harness.load<BrandMod>("/packages/brand/src/index.ts"),
      harness.load<DiMod>("/packages/di/src/index.ts"),
      harness.load<FsMod>("/packages/fs/src/index.ts"),
      harness.load<FsNodeMod>("/packages/fs-node/src/index.ts"),
      harness.load<FsNodeSetupsMod>("/packages/fs-node/src/setups.ts"),
      harness.load<IdentityMod>("/packages/harness-identity/src/index.ts"),
      harness.load<RpcMod>("/packages/rpc/src/index.ts"),
      harness.load<DigestMod>("/packages/session-digest/src/index.ts"),
      harness.load<SqliteMod>("/packages/sqlite/src/index.ts"),
      harness.load<StateSyncMod>("/packages/state-sync/src/index.ts"),
      harness.load<TransportMod>("/packages/transport/src/index.ts"),
      harness.load<GatewayUiMod>("/packages/gateway/src/ui/index.ts"),
      harness.load<SessionsUiMod>("/packages/session-manager/src/ui/index.ts"),
      harness.load<StorageUiMod>("/packages/ui-storage/src/index.ts"),
      harness.load<WorkspaceUiMod>("/packages/ui-workspace/src/index.ts"),
      harness.load<VscodeWsMod>("/packages/vscode-workspace-compat/src/index.ts"),
      harness.load<CatalogMod>("/packages/workspace-catalog/src/index.ts"),
      harness.load<WsFsMod>("/packages/workspace-fs/src/index.ts"),
      harness.load<WsFsExecutorMod>("/packages/workspace-fs/src/executor/index.ts"),
      harness.load<WsFsPickerContractMod>("/packages/workspace-fs/src/file-picker-contract.ts"),
      harness.load<WsFsSetupsMod>("/packages/workspace-fs/src/setups.ts"),
      harness.load<WsFsUiMod>("/packages/workspace-fs/src/root.ts"),
      harness.load<AcpServerMod>("/packages/acp-server/src/server.ts"),
      harness.load<ContextInjectionMod>("/packages/context-injection/src/index.ts"),
      harness.load<SessionInstructionsMod>("/packages/session-instructions/src/index.ts"),
      harness.load<SessionInstructionsSetupsMod>("/packages/session-instructions/src/setups.ts"),
      harness.load<SessionDigestTypesMod>("/packages/session-digest/src/types.ts"),
      harness.load<SessionManagerMod>("/packages/session-manager/src/index.ts"),
      harness.load<AgentPresetMod>("/packages/agent-preset/src/index.ts"),
      harness.load<ModelProviderMod>("/packages/model-provider/src/index.ts"),
      harness.load<McpMod>("/packages/mcp/src/index.ts"),
      harness.load<ExecutorContractMod>("/packages/executor-manager/src/contract.ts"),
      harness.load<ExplorerServiceMod>("/packages/ui-explorer/src/service.ts"),
      harness.load<ScmPathMod>("/packages/ui-scm/src/resource-path.ts"),
      harness.load<SecondarySidebarUiMod>("/packages/ui-secondary-sidebar/src/index.ts"),
      harness.load<VueMod>("/apps/web/src/reactivity.ts"),
    ]);
    const BaseTransportClient = transportMod.TransportClient;
    InMemoryTransportClient = class extends BaseTransportClient {
      private readonly server: InstanceType<TransportMod["RootServerTransport"]>;

      constructor(server: InstanceType<TransportMod["RootServerTransport"]>) {
        super();
        this.server = server;
      }

      override call(
        route: string,
        options?: Parameters<InstanceType<TransportMod["TransportClient"]>["call"]>[1],
      ) {
        return transportMod.dispatchServerCall(this.server, route, options);
      }

      override stream(
        route: string,
        options?: Parameters<InstanceType<TransportMod["TransportClient"]>["stream"]>[1],
      ) {
        return transportMod.dispatchServerStream(this.server, route, options);
      }
    };
  }, 30_000);

  afterEach(() => {
    while (scopes.length > 0) {
      scopes.pop()!.dispose();
    }
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  afterAll(async () => {
    await harness?.close();
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  function stubService<T>(
    base: abstract new (...args: never[]) => T,
    factory: () => unknown,
  ): new () => T {
    function Stub() {
      return factory();
    }
    Object.setPrototypeOf(Stub, base);
    Object.setPrototypeOf(Stub.prototype, base.prototype);
    return Stub as unknown as new () => T;
  }

  it("persists mixed and remote-only OsFsPath folders in SQLite and validates harnessId via StateSync", async () => {
    const dir = makeTempDir("ws-catalog-");
    const dbPath = join(dir, "catalog.db");
    const execId = brandMod.brand<FsExecutorId>("ssh:worker-a");

    const server1 = di.Scope.createRoot({ id: "server-1" });
    scopes.push(server1);
    server1.setup(() => {
      di.useServices([
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
        stateSyncMod.StateSyncServerService,
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        identityMod.HarnessIdentityService,
        catalogMod.WorkspaceCatalog,
      ]);
      wsFsSetupsMod.useWorkspaceStateSyncHandlers();
    });
    await server1.ready();

    const selfId = server1.get(identityMod.HarnessIdentityService).id;
    const remoteExecFolder = fsMod.OsFsPath.create({
      harnessId: selfId,
      executorId: execId,
      path: "/remote/work",
    });
    const localFolder = fsMod.OsFsPath.create({
      harnessId: selfId,
      path: dir,
    });

    const ws: Workspace = {
      id: brandMod.brand<WorkspaceId>("ws-mixed"),
      name: "Mixed",
      executors: [
        { executorId: execId, folders: [remoteExecFolder] },
        { folders: [localFolder] },
      ],
    };
    const remoteOnlyWs: Workspace = {
      id: brandMod.brand<WorkspaceId>("ws-remote-only"),
      name: "Remote Only",
      executors: [{ executorId: execId, folders: [remoteExecFolder] }],
    };

    const client1 = di.Scope.createRoot({ id: "client-1" });
    scopes.push(client1);
    const transport1 = server1.get(
      transportMod.ServerTransport,
    ) as InstanceType<TransportMod["RootServerTransport"]>;
    client1.provideAll([
      [
        transportMod.TransportClient,
        di.createDescriptor(InMemoryTransportClient, transport1),
      ],
      rpcMod.RpcClientService,
      stateSyncMod.StateSyncClientService,
    ]);
    await client1.ready();

    const syncClient = client1.run(() =>
      di.inject(stateSyncMod.StateSyncClientService).use(wsFsMod.WorkspaceStateSyncContract),
    );
    await new Promise((r) => setTimeout(r, 40));
    syncClient.items.items.push(ws, remoteOnlyWs);
    await new Promise((r) => setTimeout(r, 60));

    expect(server1.get(catalogMod.WorkspaceCatalog).items).toHaveLength(2);
    const stored = server1.get(catalogMod.WorkspaceCatalog).items[0]!;
    expect(stored.executors).toHaveLength(2);
    expect(stored.executors[0]!.executorId).toBe(execId);
    expect(stored.executors[0]!.folders[0]).toBeInstanceOf(fsMod.OsFsPath);
    expect(stored.executors[0]!.folders[0]!.equals(remoteExecFolder)).toBe(true);
    expect(stored.executors[1]!.executorId).toBeUndefined();
    expect(stored.executors[1]!.folders[0]!.equals(localFolder)).toBe(true);
    const storedRemoteOnly = server1.get(catalogMod.WorkspaceCatalog).items[1]!;
    expect(storedRemoteOnly.executors).toHaveLength(1);
    expect(storedRemoteOnly.executors[0]!.folders).toHaveLength(1);
    expect(storedRemoteOnly.executors[0]!.folders[0]!.equals(remoteExecFolder)).toBe(true);

    // Reject a patch containing a folder owned by a different harnessId.
    const foreignFolder = fsMod.OsFsPath.create({
      harnessId: brandMod.brand<HarnessId>("h_foreign"),
      path: "/evil",
    });
    const rawCatalog = server1.get(catalogMod.WorkspaceCatalog);
    expect(() =>
      rawCatalog.host.apply({
        opId: "foreign-op",
        ops: [
          {
            type: "insert",
            id: "ws-evil",
            beforeId: null,
            item: {
              id: "ws-evil",
              name: "Evil",
              executors: [
                {
                  folders: [
                    {
                      $variants: ["core:fs:path", "core:fs:os"],
                      harnessId: foreignFolder.harnessId,
                      path: "/evil",
                    },
                  ],
                },
              ],
            },
          },
        ],
      }),
    ).toThrow(/does not match/);

    // Reject an unnormalized OsFsPath via raw wire payload.
    expect(() =>
      rawCatalog.host.apply({
        opId: "unnorm-op",
        ops: [
          {
            type: "insert",
            id: "ws-unnorm",
            beforeId: null,
            item: {
              id: "ws-unnorm",
              name: "Unnorm",
              executors: [
                {
                  folders: [
                    {
                      $variants: ["core:fs:path", "core:fs:os"],
                      harnessId: selfId,
                      path: "/a/../b/",
                    },
                  ],
                },
              ],
            },
          },
        ],
      }),
    ).toThrow(/Expected valid instance of OsFsPath/);

    await server1.get(sqliteMod.SqliteService).flush();
    client1.dispose();
    server1.dispose();

    // Reopen from disk and verify OsFsPath instances round-trip cleanly.
    const server2 = di.Scope.createRoot({ id: "server-2" });
    scopes.push(server2);
    server2.setup(() => {
      di.useServices([
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        identityMod.HarnessIdentityService,
        catalogMod.WorkspaceCatalog,
      ]);
    });
    await server2.ready();

    const reloaded = server2.get(catalogMod.WorkspaceCatalog).items;
    expect(reloaded).toHaveLength(2);
    expect(reloaded[0]!.executors[0]!.folders[0]).toBeInstanceOf(fsMod.OsFsPath);
    expect(reloaded[0]!.executors[0]!.folders[0]!.executorId).toBe(execId);
    expect(reloaded[0]!.executors[0]!.folders[0]!.path).toBe("/remote/work");
    expect(reloaded[0]!.executors[1]!.folders[0]!.equals(localFolder)).toBe(true);
    expect(reloaded[1]!.executors[0]!.folders).toHaveLength(1);
    expect(reloaded[1]!.executors[0]!.folders[0]!.equals(remoteExecFolder)).toBe(true);
  });

  it("browses, searches, and picks files locally and on a remote W executor with OsFsPath stamping", async () => {
    const localRootDir = makeTempDir("ws-local-");
    const remoteRootDir = makeTempDir("ws-remote-");
    writeFileSync(join(localRootDir, ".gitignore"), "ignored.log\nbuild/\n");
    writeFileSync(join(localRootDir, "ignored.log"), "secret");
    mkdirSync(join(localRootDir, "build"));
    writeFileSync(join(localRootDir, "build", "out.js"), "built");
    mkdirSync(join(localRootDir, "src"));
    writeFileSync(join(localRootDir, "src", "alpha.ts"), "export const a = 1;");

    writeFileSync(join(remoteRootDir, ".gitignore"), "secret.txt\n");
    writeFileSync(join(remoteRootDir, "secret.txt"), "hidden");
    mkdirSync(join(remoteRootDir, "pkg"));
    writeFileSync(join(remoteRootDir, "pkg", "worker.ts"), "export const w = 2;");

    const workerScope = di.Scope.createRoot({ id: "worker-w" });
    scopes.push(workerScope);
    workerScope.setup(() => {
      di.useServices([
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
      ]);
      wsFsExecutorMod.setup();
    });
    await workerScope.ready();

    const remoteExecId = brandMod.brand<FsExecutorId>("ssh:devbox");
    const workerTransport = workerScope.get(
      transportMod.ServerTransport,
    ) as InstanceType<TransportMod["RootServerTransport"]>;
    const zScope = di.Scope.createRoot({ id: "harness-z" });
    scopes.push(zScope);
    zScope.setup(() => {
      di.useServices([
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
        di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
        identityMod.HarnessIdentityService,
        digestMod.SessionDigestStore,
        wsFsMod.WorkspaceBrowseService,
      ]);
      const workerClientScope = zScope.createChild({ id: "w-client" });
      workerClientScope.provideAll([
        [
          transportMod.TransportClient,
          di.createDescriptor(InMemoryTransportClient, workerTransport),
        ],
        rpcMod.RpcClientService,
      ]);
      const remoteBrowse = workerClientScope.run(() =>
        di.inject(rpcMod.RpcClientService).use(wsFsMod.NodeWorkspaceBrowseRpcContract),
      );
      const remotePicker = workerClientScope.run(() =>
        di.inject(rpcMod.RpcClientService).use(wsFsPickerContractMod.NodeFilePickerRpcContract),
      );

      wsFsSetupsMod.useWorkspaceBrowseRpcHandlers({
        getRemoteClient: async (id) => {
          if (id !== remoteExecId) throw new Error(`Executor '${id}' is not registered`);
          return remoteBrowse;
        },
      });
      wsFsSetupsMod.useFilePickerHandlers({
        getRemoteClient: async (id) => {
          if (id !== remoteExecId) throw new Error(`Executor '${id}' is not registered`);
          return remotePicker;
        },
      });
    });
    await zScope.ready();

    const selfId = zScope.get(identityMod.HarnessIdentityService).id;
    const zTransport = zScope.get(
      transportMod.ServerTransport,
    ) as InstanceType<TransportMod["RootServerTransport"]>;
    const xScope = di.Scope.createRoot({ id: "surface-x" });
    scopes.push(xScope);
    xScope.provideAll([
      [
        transportMod.TransportClient,
        di.createDescriptor(InMemoryTransportClient, zTransport),
      ],
      rpcMod.RpcClientService,
    ]);
    await xScope.ready();

    const browseRpc = xScope.run(() =>
      di.inject(rpcMod.RpcClientService).use(wsFsMod.WorkspaceBrowseRpcContract),
    );
    const pickerRpc = xScope.run(() =>
      di.inject(rpcMod.RpcClientService).use(wsFsPickerContractMod.FilePickerRpcContract),
    );

    const localRoot = fsMod.OsFsPath.create({
      harnessId: selfId,
      path: localRootDir,
    });
    const localDir = fsMod.unwrapFsRpcOutcome(
      await browseRpc.readDir({ root: localRoot, dir: localRoot }),
    );
    expect(localDir.entries.map((e) => e.name)).toEqual(["src", ".gitignore"]);
    expect(localDir.entries[0]!.path).toBeInstanceOf(fsMod.OsFsPath);
    expect(localDir.entries[0]!.path.equals(localRoot.join("src"))).toBe(true);

    const localSearch = fsMod.unwrapFsRpcOutcome(
      await browseRpc.searchFiles({ root: localRoot, query: "alp" }),
    );
    expect(localSearch.items).toHaveLength(1);
    expect(localSearch.items[0]!.relativePath).toBe("src/alpha.ts");
    expect(localSearch.items[0]!.path.equals(localRoot.join("src", "alpha.ts"))).toBe(true);

    const outsideDir = fsMod.OsFsPath.create({
      harnessId: selfId,
      path: tmpdir(),
    });
    const escapeOutcome = await browseRpc.readDir({ root: localRoot, dir: outsideDir });
    expect(escapeOutcome.ok).toBe(false);
    if (!escapeOutcome.ok) expect(escapeOutcome.reason).toBeInstanceOf(fsMod.FsInvalidPathError);

    const wrongHarnessRoot = fsMod.OsFsPath.create({
      harnessId: brandMod.brand<HarnessId>("h_other"),
      path: localRootDir,
    });
    const wrongOutcome = await browseRpc.readDir({
      root: wrongHarnessRoot,
      dir: wrongHarnessRoot,
    });
    expect(wrongOutcome.ok).toBe(false);
    if (!wrongOutcome.ok) expect(wrongOutcome.reason).toBeInstanceOf(fsMod.FsInvalidPathError);

    const remoteRoot = fsMod.OsFsPath.create({
      harnessId: selfId,
      executorId: remoteExecId,
      path: remoteRootDir,
    });
    const remoteDir = fsMod.unwrapFsRpcOutcome(
      await browseRpc.readDir({ root: remoteRoot, dir: remoteRoot }),
    );
    expect(remoteDir.entries.map((e) => e.name)).toEqual(["pkg", ".gitignore"]);
    expect(remoteDir.entries[0]!.path.executorId).toBe(remoteExecId);
    expect(remoteDir.entries[0]!.path.equals(remoteRoot.join("pkg"))).toBe(true);

    const remoteSearch = fsMod.unwrapFsRpcOutcome(
      await browseRpc.searchFiles({ root: remoteRoot, query: "wrk" }),
    );
    expect(remoteSearch.items).toHaveLength(1);
    expect(remoteSearch.items[0]!.path.equals(remoteRoot.join("pkg", "worker.ts"))).toBe(true);

    const localPick = await pickerRpc.list({ path: localRootDir });
    expect(localPick.path).toBeInstanceOf(fsMod.OsFsPath);
    expect(localPick.path.harnessId).toBe(selfId);
    expect(localPick.path.executorId).toBeUndefined();

    const remotePick = await pickerRpc.list({ executorId: remoteExecId, path: remoteRootDir });
    expect(remotePick.path).toBeInstanceOf(fsMod.OsFsPath);
    expect(remotePick.path.harnessId).toBe(selfId);
    expect(remotePick.path.executorId).toBe(remoteExecId);
    expect(
      remotePick.entries.find((e) => e.name === "pkg")?.path.equals(remoteRoot.join("pkg")),
    ).toBe(true);

    const createdRemote = await pickerRpc.createDirectory({
      executorId: remoteExecId,
      parentPath: remoteRootDir,
      name: "created-dir",
    });
    expect(createdRemote.path.equals(remoteRoot.join("created-dir"))).toBe(true);

    const sessionId = "sess-1" as Parameters<
      InstanceType<DigestMod["SessionDigestStore"]>["get"]
    >[0];
    await browseRpc.setSessionRoots({ sessionId: "sess-1", roots: [localRoot, remoteRoot] });
    const storedRoots = zScope
      .get(digestMod.SessionDigestStore)
      .get(sessionId)
      .get(wsFsMod.workspaceRootsField);
    expect(storedRoots).toHaveLength(2);
    expect(storedRoots![0]!.equals(localRoot)).toBe(true);
    expect(storedRoots![1]!.equals(remoteRoot)).toBe(true);

    await expect(
      browseRpc.setSessionRoots({ sessionId: "sess-1", roots: [wrongHarnessRoot] }),
    ).rejects.toThrow(/Path belongs to harness/);
  });

  it("routes UiWorkspaceManagerService.getRoot by root.harnessId and encodes node IDs & VS Code URIs losslessly", async () => {
    const dirA = makeTempDir("ws-a-");
    const dirB = makeTempDir("ws-b-");
    writeFileSync(join(dirA, "only-a.ts"), "a");
    writeFileSync(join(dirB, "only-b.ts"), "b");

    const harnessA = brandMod.brand<HarnessId>("h_alpha");
    const harnessB = brandMod.brand<HarnessId>("h_beta");
    const execId = brandMod.brand<FsExecutorId>("ssh:box");

    const trickyRoot = fsMod.OsFsPath.create({
      harnessId: harnessA,
      path: "/repo::with::colons",
    });
    const nodeId = wsFsMod.workspaceNodeId(trickyRoot, "dir/file::1.ts");
    const parsed = wsFsMod.parseWorkspaceNodeId(nodeId);
    expect(parsed).toEqual({ rootKey: trickyRoot.key, relativePath: "dir/file::1.ts" });

    const localPath = fsMod.OsFsPath.create({
      harnessId: harnessA,
      path: "/repo/a.ts",
    });
    const remoteHarnessPath = fsMod.OsFsPath.create({
      harnessId: harnessB,
      path: "/repo/a.ts",
    });
    const remoteExecPath = fsMod.OsFsPath.create({
      harnessId: harnessA,
      executorId: execId,
      path: "/repo/a.ts",
    });
    const localRoot = fsMod.OsFsPath.create({
      harnessId: harnessA,
      path: "/repo",
    });

    const localUri = vscodeWsMod.osFsPathToUri(localPath, harnessA);
    expect(localUri.scheme).toBe("file");
    expect(vscodeWsMod.uriToOsFsPath(localUri, [localRoot], harnessA)?.equals(localPath)).toBe(
      true,
    );

    const remoteHarnessUri = vscodeWsMod.osFsPathToUri(remoteHarnessPath, harnessA);
    expect(remoteHarnessUri.scheme).toBe("harness-fs");
    expect(
      vscodeWsMod.uriToOsFsPath(remoteHarnessUri, [], harnessA)?.equals(remoteHarnessPath),
    ).toBe(true);

    const remoteExecUri = vscodeWsMod.osFsPathToUri(remoteExecPath, harnessA);
    expect(remoteExecUri.scheme).toBe("harness-fs");
    expect(vscodeWsMod.uriToOsFsPath(remoteExecUri, [], harnessA)?.equals(remoteExecPath)).toBe(
      true,
    );
    expect(
      vscodeWsMod
        .uriToOsFsPath(vscodeWsMod.Uri.parse(remoteExecUri.toString()), [], harnessA)
        ?.equals(remoteExecPath),
    ).toBe(true);

    // Windows drive + UNC URI round-trips (both local file:// and remote harness-fs://, including string round-trip).
    const winLocalRoot = fsMod.OsFsPath.create({
      harnessId: harnessA,
      path: "C:\\Projects\\Repo",
    });
    const winLocalFile = winLocalRoot.join("src", "app.ts");
    const winLocalUri = vscodeWsMod.osFsPathToUri(winLocalFile, harnessA);
    expect(winLocalUri.scheme).toBe("file");
    expect(
      vscodeWsMod
        .uriToOsFsPath(vscodeWsMod.Uri.parse(winLocalUri.toString()), [winLocalRoot], harnessA)
        ?.equals(winLocalFile),
    ).toBe(true);

    const winUncLocalRoot = fsMod.OsFsPath.create({
      harnessId: harnessA,
      path: "\\\\fileserver\\share\\repo",
    });
    const winUncLocalFile = winUncLocalRoot.join("dir", "a.ts");
    const winUncLocalUri = vscodeWsMod.osFsPathToUri(winUncLocalFile, harnessA);
    expect(winUncLocalUri.scheme).toBe("file");
    expect(
      vscodeWsMod
        .uriToOsFsPath(
          vscodeWsMod.Uri.parse(winUncLocalUri.toString()),
          [winUncLocalRoot],
          harnessA,
        )
        ?.equals(winUncLocalFile),
    ).toBe(true);

    const winRemoteDrive = fsMod.OsFsPath.create({
      harnessId: harnessB,
      executorId: execId,
      path: "C:\\Users\\Dev\\file.ts",
    });
    const winRemoteDriveUri = vscodeWsMod.osFsPathToUri(winRemoteDrive, harnessA);
    expect(winRemoteDriveUri.scheme).toBe("harness-fs");
    expect(
      vscodeWsMod
        .uriToOsFsPath(vscodeWsMod.Uri.parse(winRemoteDriveUri.toString()), [], harnessA)
        ?.equals(winRemoteDrive),
    ).toBe(true);

    const winRemoteUnc = fsMod.OsFsPath.create({
      harnessId: harnessB,
      executorId: execId,
      path: "\\\\server\\share\\dir\\file.ts",
    });
    const winRemoteUncUri = vscodeWsMod.osFsPathToUri(winRemoteUnc, harnessA);
    expect(winRemoteUncUri.scheme).toBe("harness-fs");
    expect(winRemoteUncUri.path).toBe("//server/share/dir/file.ts");
    expect(
      vscodeWsMod.uriToOsFsPath(winRemoteUncUri, [], harnessA)?.equals(winRemoteUnc),
    ).toBe(true);
    expect(
      vscodeWsMod
        .uriToOsFsPath(vscodeWsMod.Uri.parse(winRemoteUncUri.toString()), [], harnessA)
        ?.equals(winRemoteUnc),
    ).toBe(true);

    const calls: string[] = [];
    const makeRpc = (tag: string, targetDir: string, harnessId: HarnessId) => {
      const svc = new wsFsMod.WorkspaceBrowseService();
      return {
        use: (contract: unknown) => {
          if (contract === wsFsMod.WorkspaceBrowseRpcContract) {
            return {
              readDir: async ({ root }: { root: InstanceType<FsMod["OsFsPath"]> }) => {
                calls.push(`${tag}:${root.path}`);
                const res = await svc.readDir(targetDir, targetDir);
                return {
                  ok: true as const,
                  value: {
                    entries: res.entries.map((entry) => ({
                      ...entry,
                      path: fsMod.OsFsPath.create({
                        harnessId,
                        path: entry.path,
                      }),
                    })),
                    truncated: res.truncated,
                  },
                };
              },
              searchFiles: async () => ({
                ok: true as const,
                value: { items: [], truncated: false },
              }),
              setSessionRoots: async () => undefined,
            };
          }
          throw new Error("unexpected contract");
        },
      };
    };

    const sharedA = fsMod.OsFsPath.create({ harnessId: harnessA, path: dirA });
    const sharedB = fsMod.OsFsPath.create({ harnessId: harnessB, path: dirA });

    const uiScope = di.Scope.createRoot({ id: "ui-root" });
    scopes.push(uiScope);
    const remoteHarnessScope = uiScope.createChild({ id: "remote-harness-b" });

    const RpcA = stubService(rpcMod.RpcClientService, () => makeRpc("A", dirA, harnessA));
    const RpcB = stubService(rpcMod.RpcClientService, () => makeRpc("B", dirB, harnessB));
    const SyncA = stubService(stateSyncMod.StateSyncClientService, () => ({
      use: () => ({
        items: {
          items: vue.reactive([{ id: "ws-a", name: "A", executors: [{ folders: [sharedA] }] }]),
          synced: true,
        },
      }),
    }));
    const SyncB = stubService(stateSyncMod.StateSyncClientService, () => ({
      use: () => ({
        items: {
          items: vue.reactive([{ id: "ws-b", name: "B", executors: [{ folders: [sharedB] }] }]),
          synced: true,
        },
      }),
    }));
    const StorageStub = stubService(storageUiMod.UiStorageService, () => ({
      use: () => vue.reactive({ activeWorkspaceId: "ws-a", lastPickerParent: "" }),
    }));
    const SessionsStub = stubService(sessionsUiMod.UiSessionManagerService, () => ({
      current: vue.shallowRef(null),
    }));
    const GatewayStub = stubService(gatewayUiMod.UiGatewayService, () => ({
      defaultHarnessId: vue.shallowRef(harnessA),
      harnesses: vue.shallowRef([
        { harnessId: harnessA, name: "Local", status: "connected", kind: "local" },
        { harnessId: harnessB, name: "Remote B", status: "connected", kind: "ssh" },
      ]),
      scope: (id: string) => (id === harnessB ? remoteHarnessScope : uiScope),
    }));

    remoteHarnessScope.provideAll([
      [rpcMod.RpcClientService, RpcB],
      [stateSyncMod.StateSyncClientService, SyncB],
    ]);
    uiScope.provideAll([
      [rpcMod.RpcClientService, RpcA],
      [stateSyncMod.StateSyncClientService, SyncA],
      [storageUiMod.UiStorageService, StorageStub],
      [sessionsUiMod.UiSessionManagerService, SessionsStub],
      [gatewayUiMod.UiGatewayService, GatewayStub],
      workspaceUiMod.UiWorkspaceManagerService,
    ]);
    await uiScope.ready();

    const uiWorkspace = uiScope.get(workspaceUiMod.UiWorkspaceManagerService);
    const rootA = uiWorkspace.getRoot(sharedA);
    const rootB = uiWorkspace.getRoot(sharedB);
    expect(rootA).not.toBe(rootB);

    const listingA = await rootA.loadDir("", true);
    const listingB = await rootB.loadDir("", true);
    expect(listingA.entries.map((e) => e.name)).toEqual(["only-a.ts"]);
    expect(listingB.entries.map((e) => e.name)).toEqual(["only-b.ts"]);
    expect(calls).toContain(`A:${sharedA.path}`);
    expect(calls).toContain(`B:${sharedB.path}`);

    const [accessMod, accessSetupsMod, wsAccessMod, fsAccessMod] = await Promise.all([
      harness.load<typeof import("../../packages/access/src/index.ts")>(
        "/packages/access/src/index.ts",
      ),
      harness.load<typeof import("../../packages/access/src/setups.ts")>(
        "/packages/access/src/setups.ts",
      ),
      harness.load<typeof import("../../packages/workspace-catalog/src/access.ts")>(
        "/packages/workspace-catalog/src/access.ts",
      ),
      harness.load<typeof import("../../packages/fs/src/access.ts")>(
        "/packages/fs/src/access.ts",
      ),
    ]);
    const guardScope = di.Scope.createRoot({ id: "browse-guard-check" });
    scopes.push(guardScope);
    const guardDir = makeTempDir("ws-guard-");
    const guardRoot = fsMod.OsFsPath.create({ harnessId: harnessA, path: guardDir });
    guardScope.setup(() => {
      di.useServices([
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        accessMod.AccessPolicyService,
        rpcMod.RpcServerService,
        stateSyncMod.StateSyncServerService,
        di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
        di.createDescriptor(identityMod.HarnessIdentityService, { id: harnessA }),
        catalogMod.WorkspaceCatalog,
        wsFsMod.WorkspaceBrowseService,
      ]);
      accessSetupsMod.useTransportAccessMiddleware();
      wsFsSetupsMod.useWorkspaceBrowseRpcHandlers();
    });
    await guardScope.ready();
    const ws = {
      id: brandMod.brand<import("../../packages/workspace-catalog/src/types.ts").WorkspaceId>(
        "ws-guard",
      ),
      name: "guard-ws",
      executors: [{ folders: [guardRoot] }],
    };
    guardScope.get(catalogMod.WorkspaceCatalog).host.items.push(ws);
    const guardTransport = guardScope.get(transportMod.ServerTransport);
    const observerMeta = new transportMod.TransportMeta().set(
      accessMod.transportAuthorityField,
      accessMod.AccessAuthority.create({
        principal: accessMod.AnonymousAccessPrincipal.create(),
        grants: [
          accessMod.AccessGrant.create({
            path: [wsAccessMod.WorkspaceAccessResource.create({ workspaceId: ws.id })],
            capabilities: [fsAccessMod.FsReadCapability.create()],
          }),
        ],
      }),
    );
    const ownerMeta = new transportMod.TransportMeta().set(
      accessMod.transportAuthorityField,
      accessMod.AccessAuthority.full(accessMod.OwnerAccessPrincipal.create()),
    );
    await expect(
      transportMod.dispatchServerCall(guardTransport, "rpc:workspaceBrowse.setSessionRoots", {
        body: JSON.stringify({ sessionId: "s1", roots: [] }),
        meta: observerMeta,
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      transportMod.dispatchServerCall(guardTransport, "rpc:workspaceBrowse.setSessionRoots", {
        body: JSON.stringify({ sessionId: "s1", roots: [] }),
        meta: ownerMeta,
      }),
    ).resolves.toBeUndefined();
  });

  it("watches root directory changes through FsService.watch on WorkspaceRootService", async () => {
    const dir = makeTempDir("ws-watch-");
    writeFileSync(join(dir, "initial.txt"), "hi");

    const scope = di.Scope.createRoot({ id: "watch-test" });
    scopes.push(scope);
    const selfId = brandMod.brand<HarnessId>("h_watch");
    scope.setup(() => {
      di.useServices([
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
        di.createDescriptor(fsNodeMod.NodeFsService, { overrideId: "fsi_watch_test" }),
        fsMod.FsService,
        wsFsMod.WorkspaceBrowseService,
      ]);
      fsNodeSetupsMod.useLocalOsFsProvider({ harnessId: selfId });
      wsFsSetupsMod.useWorkspaceBrowseRpcHandlers({ harnessId: selfId });
    });
    await scope.ready();

    const transport = scope.get(
      transportMod.ServerTransport,
    ) as InstanceType<TransportMod["RootServerTransport"]>;
    const rootOsPath = fsMod.OsFsPath.create({ harnessId: selfId, path: dir });
    const clientScope = scope.createChild({ id: "watch-client" });
    clientScope.provideAll([
      [
        transportMod.TransportClient,
        di.createDescriptor(InMemoryTransportClient, transport),
      ],
      rpcMod.RpcClientService,
    ]);
    await clientScope.ready();

    const rootScope = clientScope.createChild({ id: "root-watch-svc" });
    rootScope.provide(
      wsFsUiMod.WorkspaceRootService,
      di.createDescriptor(wsFsUiMod.WorkspaceRootService, rootOsPath),
    );
    const rootSvc = rootScope.get(wsFsUiMod.WorkspaceRootService);
    await rootScope.ready();

    const initial = await rootSvc.loadDir("");
    expect(initial.entries.map((e) => e.name)).toEqual(["initial.txt"]);

    const events: string[] = [];
    rootSvc.onFileChange((event) => {
      events.push(`${event.type}:${event.relativePath}`);
    });

    await new Promise((r) => setTimeout(r, 150));
    writeFileSync(join(dir, "added.txt"), "new");

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (rootSvc.getDirResult("")?.entries.some((e) => e.name === "added.txt")) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(rootSvc.getDirResult("")?.entries.map((e) => e.name)).toEqual([
      "added.txt",
      "initial.txt",
    ]);
    expect(events.some((e) => e.endsWith(":added.txt"))).toBe(true);
  });

  it("rejects foreign harnessId rows when loading WorkspaceCatalog from SQLite", async () => {
    const dir = makeTempDir("ws-catalog-bad-");
    const dbPath = join(dir, "bad.db");

    const seed = di.Scope.createRoot({ id: "seed-bad" });
    scopes.push(seed);
    seed.setup(() => {
      di.useServices([
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        identityMod.HarnessIdentityService,
        catalogMod.WorkspaceCatalog,
      ]);
    });
    await seed.ready();
    const sqlite = seed.get(sqliteMod.SqliteService);
    sqlite.write(
      "INSERT INTO workspaces (position, id, name, executors) VALUES (?, ?, ?, ?)",
      0,
      "ws-foreign",
      "Foreign",
      JSON.stringify([
        {
          folders: [
            {
              $variants: ["core:fs:path", "core:fs:os"],
              harnessId: "h_foreign_other",
              path: "/foreign",
            },
          ],
        },
      ]),
    );
    await sqlite.flush();
    seed.dispose();

    const reopened = di.Scope.createRoot({ id: "reopen-bad" });
    scopes.push(reopened);
    reopened.setup(() => {
      di.useServices([
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        identityMod.HarnessIdentityService,
        catalogMod.WorkspaceCatalog,
      ]);
    });
    await expect(reopened.ready()).rejects.toThrow(/does not match/);
  });

  it("routes setSessionRoots and openFolder to the owning remote harness", async () => {
    const harnessA = brandMod.brand<HarnessId>("h_local_a");
    const harnessB = brandMod.brand<HarnessId>("h_remote_b");
    const harnessC = brandMod.brand<HarnessId>("h_offline_c");

    const rootA = fsMod.OsFsPath.create({ harnessId: harnessA, path: "/local/a" });
    const rootB1 = fsMod.OsFsPath.create({ harnessId: harnessB, path: "/remote/b1" });
    const rootB2 = fsMod.OsFsPath.create({ harnessId: harnessB, path: "/remote/b2" });
    const rootBNew = fsMod.OsFsPath.create({ harnessId: harnessB, path: "/remote/new" });
    const rootC = fsMod.OsFsPath.create({ harnessId: harnessC, path: "/offline/c" });

    const setRootsCalls: Array<{ tag: string; sessionId: string; roots: string[] }> = [];
    const makeRpc = (tag: string) => ({
      use: (contract: unknown) => {
        if (contract === wsFsMod.WorkspaceBrowseRpcContract) {
          return {
            readDir: async () => ({ ok: true as const, value: { entries: [], truncated: false } }),
            searchFiles: async () => ({ ok: true as const, value: { items: [], truncated: false } }),
            setSessionRoots: async (input: {
              sessionId: string;
              roots: readonly InstanceType<FsMod["OsFsPath"]>[];
            }) => {
              setRootsCalls.push({
                tag,
                sessionId: input.sessionId,
                roots: input.roots.map((r) => r.path),
              });
            },
          };
        }
        throw new Error("unexpected contract");
      },
    });

    const localItems = vue.reactive<Workspace[]>([
      { id: brandMod.brand<WorkspaceId>("ws-a"), name: "A", executors: [{ folders: [rootA] }] },
    ]);
    const remoteItems = vue.reactive<Workspace[]>([
      { id: brandMod.brand<WorkspaceId>("ws-b"), name: "B", executors: [{ folders: [rootB1] }] },
    ]);
    const sessionDigest = vue.reactive(
      new Map<unknown, unknown>([[wsFsMod.workspaceRootsField, [rootB1]]]),
    );
    const currentSession = vue.shallowRef<{
      id: string;
      workspaceId: WorkspaceId;
      digest: { get: (field: unknown) => unknown };
    } | null>({
      id: "sess-remote-1",
      workspaceId: brandMod.brand<WorkspaceId>("ws-b"),
      digest: { get: (field: unknown) => sessionDigest.get(field) },
    });

    const uiScope = di.Scope.createRoot({ id: "ui-remote-routing" });
    scopes.push(uiScope);
    const remoteScope = uiScope.createChild({ id: "remote-b" });

    remoteScope.provideAll([
      [rpcMod.RpcClientService, stubService(rpcMod.RpcClientService, () => makeRpc("B"))],
      [
        stateSyncMod.StateSyncClientService,
        stubService(stateSyncMod.StateSyncClientService, () => ({
          use: () => ({ items: { items: remoteItems, synced: true } }),
        })),
      ],
    ]);
    uiScope.provideAll([
      [rpcMod.RpcClientService, stubService(rpcMod.RpcClientService, () => makeRpc("A"))],
      [
        stateSyncMod.StateSyncClientService,
        stubService(stateSyncMod.StateSyncClientService, () => ({
          use: () => ({ items: { items: localItems, synced: true } }),
        })),
      ],
      [
        storageUiMod.UiStorageService,
        stubService(storageUiMod.UiStorageService, () => ({
          use: () => vue.reactive({ activeWorkspaceId: "ws-b", lastPickerParent: "" }),
        })),
      ],
      [
        sessionsUiMod.UiSessionManagerService,
        stubService(sessionsUiMod.UiSessionManagerService, () => ({ current: currentSession })),
      ],
      [
        gatewayUiMod.UiGatewayService,
        stubService(gatewayUiMod.UiGatewayService, () => ({
          defaultHarnessId: vue.shallowRef(harnessA),
          harnesses: vue.shallowRef([
            { harnessId: harnessA, name: "Local", status: "connected", kind: "local" },
            { harnessId: harnessB, name: "Remote B", status: "connected", kind: "ssh" },
          ]),
          scope: (id: string) => (id === harnessB ? remoteScope : uiScope),
        })),
      ],
      workspaceUiMod.UiWorkspaceManagerService,
    ]);
    await uiScope.ready();

    const uiWorkspace = uiScope.get(workspaceUiMod.UiWorkspaceManagerService);
    uiScope.setup(() => {
      uiWorkspace.hooks.activeContext.use((_input, next) => {
        const current = currentSession.value;
        if (!current) return next();
        return {
          id: current.id,
          workspaceId: current.workspaceId,
          roots: current.digest.get(wsFsMod.workspaceRootsField) as typeof rootB1[] | undefined,
        };
      });
    });
    const openedRemote = uiWorkspace.openFolder(rootBNew);
    expect(remoteItems.some((ws) => ws.id === openedRemote.id)).toBe(true);
    expect(localItems.some((ws) => ws.id === openedRemote.id)).toBe(false);

    expect(() => uiWorkspace.openFolder(rootC)).toThrow(/not connected/);
  });

  it("validates ExecutorHostRpcContract OsFsPath-like outputs at runtime", () => {
    const schema = executorContractMod.ExecutorHostRpcContract.endpoints.createDirectory.output;
    const valid = fsMod.OsFsPath.create({
      harnessId: brandMod.brand<HarnessId>("h_exec"),
      executorId: brandMod.brand<FsExecutorId>("ssh:dev"),
      path: "/work/dir",
    });
    expect(schema.safeParse({ path: valid }).success).toBe(true);
    expect(schema.safeParse({ path: {} }).success).toBe(false);
    expect(schema.safeParse({ path: { harnessId: "", path: "/a" } }).success).toBe(false);
    expect(schema.safeParse({ path: { harnessId: "h", path: "" } }).success).toBe(false);
    expect(
      schema.safeParse({ path: { harnessId: "h", path: "/a", executorId: "" } }).success,
    ).toBe(false);
  });

  it("resolves SCM harness-fs and Windows case-folded file URIs and reveals Windows files case-insensitively", async () => {
    const harnessA = brandMod.brand<HarnessId>("h_alpha");
    const harnessB = brandMod.brand<HarnessId>("h_beta");
    const execId = brandMod.brand<FsExecutorId>("ssh:box");

    const winRoot = fsMod.OsFsPath.create({ harnessId: harnessA, path: "C:\\Repo" });
    const uncRoot = fsMod.OsFsPath.create({ harnessId: harnessA, path: "\\\\server\\share" });
    const remoteExecRoot = fsMod.OsFsPath.create({
      harnessId: harnessB,
      executorId: execId,
      path: "/remote/repo",
    });
    const roots = [winRoot, uncRoot, remoteExecRoot];

    const winResolved = scmPathMod.resolveUriLikePath(
      {
        scheme: "file",
        authority: "",
        path: "/c:/repo/SRC/App.ts",
        fsPath: "/c:/repo/SRC/App.ts",
        toString: () => "file:///c:/repo/SRC/App.ts",
      },
      roots,
    );
    expect(winResolved?.root?.equals(winRoot)).toBe(true);
    expect(winResolved?.relativePath).toBe("SRC/App.ts");
    expect(winResolved?.path.equals(winRoot.join("src", "app.ts"))).toBe(true);

    const uncResolved = scmPathMod.resolveRawPathOrUri("file://SERVER/Share/dir/a.ts", roots);
    expect(uncResolved?.root?.equals(uncRoot)).toBe(true);
    expect(uncResolved?.relativePath).toBe("dir/a.ts");
    expect(uncResolved?.path.equals(uncRoot.join("dir", "a.ts"))).toBe(true);

    const remoteUri = vscodeWsMod.osFsPathToUri(remoteExecRoot.join("src", "index.ts"), harnessA);
    const remoteResolved = scmPathMod.resolveUriLikePath(remoteUri, roots);
    expect(remoteResolved?.root?.equals(remoteExecRoot)).toBe(true);
    expect(remoteResolved?.relativePath).toBe("src/index.ts");
    expect(remoteResolved?.path.equals(remoteExecRoot.join("src", "index.ts"))).toBe(true);

    expect(scmPathMod.resolveRawPathOrUri("harness-fs://%ZZ/a", roots)).toBeUndefined();

    // UiExplorerService.revealFile matches Windows segments case-insensitively and preserves on-disk casing.
    const openedPanels: string[] = [];
    const explorerScope = di.Scope.createRoot({ id: "explorer-win-reveal" });
    scopes.push(explorerScope);
    const winWorkspace = {
      id: brandMod.brand<WorkspaceId>("ws-win"),
      name: "Win",
      executors: [{ folders: [winRoot] }],
    };
    explorerScope.provideAll([
      [
        workspaceUiMod.UiWorkspaceService,
        stubService(workspaceUiMod.UiWorkspaceService, () => ({
          id: winWorkspace.id,
          workspace: vue.shallowRef(winWorkspace),
          roots: vue.shallowRef([winRoot]),
          getRoot: () => ({
            loadDir: async (parent: string) => {
              if (parent === "") {
                return {
                  entries: [
                    {
                      name: "src",
                      relativePath: "src",
                      type: "directory",
                      path: winRoot.join("src"),
                    },
                  ],
                  truncated: false,
                };
              }
              if (parent === "src") {
                return {
                  entries: [
                    {
                      name: "app.ts",
                      relativePath: "src/app.ts",
                      type: "file",
                      path: winRoot.join("src", "app.ts"),
                    },
                  ],
                  truncated: false,
                };
              }
              return undefined;
            },
          }),
        })),
      ],
      [
        secondarySidebarUiMod.UiSecondarySidebarService,
        stubService(secondarySidebarUiMod.UiSecondarySidebarService, () => ({
          open: (id: string) => openedPanels.push(id),
        })),
      ],
      explorerServiceMod.UiExplorerService,
    ]);
    await explorerScope.ready();

    const explorer = explorerScope.get(explorerServiceMod.UiExplorerService);
    const revealed = await explorer.revealFile(winRoot.join("SRC", "APP.TS"));
    const treeState = explorer.treeState;
    expect(revealed).toBe(true);
    expect(treeState.selectedIds).toEqual([wsFsMod.workspaceNodeId(winRoot, "src/app.ts")]);
    expect(treeState.expandedIds).toContain(wsFsMod.workspaceNodeId(winRoot, "src"));
    expect(openedPanels).toEqual(["files"]);
  });

  it("enforces local harnessId and rejects remote-only workspaces in AcpServer and session-instructions", async () => {
    const localDir = makeTempDir("acp-local-");
    const extraLocalDir = makeTempDir("acp-extra-");
    const selfId = brandMod.brand<HarnessId>("h_self");
    const otherId = brandMod.brand<HarnessId>("h_foreign");
    const execId = brandMod.brand<FsExecutorId>("ssh:dev");

    const localWs: Workspace = {
      id: brandMod.brand<WorkspaceId>("ws-local"),
      name: "Local",
      executors: [
        {
          folders: [
            fsMod.OsFsPath.create({ harnessId: selfId, path: localDir }),
            fsMod.OsFsPath.create({ harnessId: otherId, path: "/foreign/dir" }),
            fsMod.OsFsPath.create({ harnessId: selfId, path: extraLocalDir }),
          ],
        },
        {
          executorId: execId,
          folders: [
            fsMod.OsFsPath.create({ harnessId: selfId, executorId: execId, path: "/remote/exec" }),
          ],
        },
      ],
    };
    const remoteOnlyWs: Workspace = {
      id: brandMod.brand<WorkspaceId>("ws-remote-only"),
      name: "Remote Only",
      executors: [
        {
          executorId: execId,
          folders: [
            fsMod.OsFsPath.create({ harnessId: selfId, executorId: execId, path: "/remote/only" }),
          ],
        },
      ],
    };

    const digests = new Map<string, Map<unknown, unknown>>([
      ["sess-local", new Map([[sessionDigestTypesMod.sessionWorkspaceIdField, localWs.id]])],
      ["sess-remote", new Map([[sessionDigestTypesMod.sessionWorkspaceIdField, remoteOnlyWs.id]])],
    ]);
    const sessionsMap = new Map<string, unknown>([
      ["sess-local", { id: "sess-local", draft: false, scope: di.Scope.createRoot({ id: "s1" }) }],
      ["sess-remote", { id: "sess-remote", draft: false, scope: di.Scope.createRoot({ id: "s2" }) }],
    ]);
    scopes.push(
      (sessionsMap.get("sess-local") as { scope: ReturnType<DiMod["Scope"]["createRoot"]> }).scope,
      (sessionsMap.get("sess-remote") as { scope: ReturnType<DiMod["Scope"]["createRoot"]> }).scope,
    );

    const acpScope = di.Scope.createRoot({ id: "acp-remote-check" });
    scopes.push(acpScope);
    acpScope.provideAll([
      [
        identityMod.HarnessIdentityService,
        stubService(identityMod.HarnessIdentityService, () => ({ id: selfId })),
      ],
      [
        catalogMod.WorkspaceCatalog,
        stubService(catalogMod.WorkspaceCatalog, () => ({
          items: [localWs, remoteOnlyWs],
          host: { items: [localWs, remoteOnlyWs] },
          resolve: (id: WorkspaceId | undefined) =>
            [localWs, remoteOnlyWs].find((w) => w.id === id) ?? localWs,
          resolveBinding: (id: WorkspaceId | undefined) =>
            [localWs, remoteOnlyWs].find((w) => w.id === id),
        })),
      ],
      [
        sessionManagerMod.SessionManager,
        stubService(sessionManagerMod.SessionManager, () => ({ sessions: sessionsMap })),
      ],
      [
        digestMod.SessionDigestStore,
        stubService(digestMod.SessionDigestStore, () => ({ digests })),
      ],
      [
        agentPresetMod.AgentPresetRegistry,
        stubService(agentPresetMod.AgentPresetRegistry, () => ({
          presets: new Map(),
          defaultId: vue.shallowRef(undefined),
        })),
      ],
      [
        modelProviderMod.ModelProviderManager,
        stubService(modelProviderMod.ModelProviderManager, () => ({ models: [] })),
      ],
      [mcpMod.McpService, stubService(mcpMod.McpService, () => ({}))],
    ]);
    await acpScope.ready();

    const server = new acpServerMod.AcpServer(acpScope);
    const listed = server.listSessions({});
    expect(listed.sessions.map((s) => s.sessionId)).toEqual(["sess-local"]);
    expect(listed.sessions[0]!.cwd).toBe(localDir);

    await expect(
      server.loadSession(
        { sessionId: "sess-remote", cwd: localDir, mcpServers: [] },
        { notify: async () => undefined } as never,
      ),
    ).rejects.toThrow(/remote workspace without a local folder/);

    // session-instructions filters out both remote executors and foreign harnessId folders.
    let sourceFn: (() => unknown) | undefined;
    const instrScope = acpScope.createChild({ id: "instr-check" });
    instrScope.provideAll([
      [
        digestMod.SessionDigestService,
        stubService(digestMod.SessionDigestService, () => ({
          get: (field: unknown) =>
            field === sessionDigestTypesMod.sessionWorkspaceIdField ? localWs.id : undefined,
        })),
      ],
      [
        sessionInstructionsMod.SessionInstructionsService,
        stubService(sessionInstructionsMod.SessionInstructionsService, () => ({ get: () => "" })),
      ],
      [
        contextInjectionMod.ContextInjectionService,
        stubService(contextInjectionMod.ContextInjectionService, () => ({
          useSource: (_id: string, fn: () => unknown) => {
            sourceFn = fn;
          },
        })),
      ],
    ]);
    instrScope.setup(() => {
      sessionInstructionsSetupsMod.useSessionInstructionsSource();
    });
    await instrScope.ready();

    const msg = sourceFn?.() as { content: readonly { text: string }[] } | undefined;
    const text = msg?.content[0]?.text ?? "";
    expect(text).toContain(extraLocalDir);
    expect(text).not.toContain("/remote/exec");
    expect(text).not.toContain("/foreign/dir");
  });
});
