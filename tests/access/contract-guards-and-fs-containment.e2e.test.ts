import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type WebScopeMod = typeof import("../../apps/web/src/server/scope.ts");
type AccessMod = typeof import("../../packages/access/src/index.ts");
type DiMod = typeof import("../../packages/di/src/index.ts");
type VariantsMod = typeof import("../../packages/variants/src/index.ts");
type TransportMod = typeof import("../../packages/transport/src/index.ts");
type DirectMod = typeof import("../../packages/transport-direct/src/index.ts");
type RpcMod = typeof import("../../packages/rpc/src/index.ts");
type StreamMod = typeof import("../../packages/stream/src/index.ts");
type StateSyncMod = typeof import("../../packages/state-sync/src/index.ts");
type SqliteMod = typeof import("../../packages/sqlite/src/index.ts");
type GatewayMod = typeof import("../../packages/gateway/src/index.ts");
type GatewayAccessMod = typeof import("../../packages/gateway/src/access.ts");
type IdentityMod = typeof import("../../packages/harness-identity/src/index.ts");
type FsMod = typeof import("../../packages/fs/src/index.ts");
type FsAccessMod = typeof import("../../packages/fs/src/access.ts");
type CatalogMod = typeof import("../../packages/workspace-catalog/src/index.ts");
type WsAccessMod = typeof import("../../packages/workspace-catalog/src/access.ts");
type WsSyncMod = typeof import("../../packages/workspace-fs/src/contract.ts");
type WsBrowseMod = typeof import("../../packages/workspace-fs/src/rpc.ts");
type FilePickerMod = typeof import("../../packages/workspace-fs/src/file-picker-contract.ts");
type SessionManagerMod = typeof import("../../packages/session-manager/src/index.ts");
type SessionsContractMod = typeof import("../../packages/session-manager/src/contract.ts");
type SessionAccessMod = typeof import("../../packages/session-manager/src/access.ts");
type DigestMod = typeof import("../../packages/session-digest/src/index.ts");
type DigestContractMod = typeof import("../../packages/session-digest/src/contract.ts");
type DigestTypesMod = typeof import("../../packages/session-digest/src/types.ts");
type DigestAccessMod = typeof import("../../packages/session-digest/src/access.ts");
type SubagentTypesMod = typeof import("../../packages/subagent/src/types.ts");
type ForkContractMod = typeof import("../../packages/session-fork/src/contract.ts");
type ForkTypesMod = typeof import("../../packages/session-fork/src/types.ts");
type TitleContractMod = typeof import("../../packages/session-title/src/contract.ts");
type PinContractMod = typeof import("../../packages/session-pin/src/contract.ts");
type ArchiveTypesMod = typeof import("../../packages/session-archive/src/types.ts");
type InstructionsContractMod = typeof import("../../packages/session-instructions/src/contract.ts");
type TranscriptContractMod = typeof import("../../packages/chat-transcript/src/contract.ts");
type ChatQueueMod = typeof import("../../packages/chat-queue/src/index.ts");
type ChatQueueContractMod = typeof import("../../packages/chat-queue/src/contract.ts");
type ComposerContractMod = typeof import("../../packages/chat-composer/src/contract.ts");
type ChatControlContractMod = typeof import("../../packages/chat-control/src/contract.ts");
type ChatRewindContractMod = typeof import("../../packages/chat-rewind/src/contract.ts");
type CodexPlanContractMod = typeof import("../../packages/codex-plan/src/contract.ts");
type ModelSelectionContractMod = typeof import("../../packages/model-selection/src/contract.ts");
type ModelFavoritesContractMod = typeof import("../../packages/model-favorites/src/contract.ts");
type SkillsContractMod = typeof import("../../packages/skills/src/contract.ts");
type SlashCommandsContractMod = typeof import("../../packages/slash-commands/src/contract.ts");
type InteractionMod = typeof import("../../packages/user-interaction/src/index.ts");
type LlmMod = typeof import("../../packages/llm/src/index.ts");
type LlmAccessMod = typeof import("../../packages/llm/src/access.ts");
type TerminalContractMod = typeof import("../../packages/terminal/src/contract.ts");
type McpContractMod = typeof import("../../packages/mcp/src/contract.ts");
type ProviderManagerContractMod = typeof import("../../packages/provider-manager/src/contract.ts");
type ScratchContractMod = typeof import("../../packages/scratch-workspace/src/contract.ts");
type ImageContractMod = typeof import("../../packages/image-storage/src/contract.ts");
type ExtHostRpcMod = typeof import("../../packages/vscode-ext-host/src/rpc.ts");
type TokenUsageContractMod = typeof import("../../packages/token-usage/src/contract.ts");
type SearchContractMod = typeof import("../../packages/session-search/src/contract.ts");
type PresetMod = typeof import("../../packages/agent-preset/src/index.ts");

type SessionId = import("../../packages/session-manager/src/types.ts").SessionId;
type WorkspaceId = import("../../packages/workspace-catalog/src/types.ts").WorkspaceId;
type AccessGrant = import("../../packages/access/src/index.ts").AccessGrant;
type AccessPrincipal = import("../../packages/access/src/index.ts").AccessPrincipal;
type AccessResource = import("../../packages/access/src/index.ts").AccessResource;
type TransportMeta = import("../../packages/transport/src/index.ts").TransportMeta;

let modules: HarnessModules;
let web: WebScopeMod;
let access: AccessMod;
let di: DiMod;
let variants: VariantsMod;
let transport: TransportMod;
let direct: DirectMod;
let rpc: RpcMod;
let stream: StreamMod;
let stateSync: StateSyncMod;
let sqlite: SqliteMod;
let gatewayMod: GatewayMod;
let gatewayAccess: GatewayAccessMod;
let identityMod: IdentityMod;
let fsMod: FsMod;
let fsAccess: FsAccessMod;
let catalogMod: CatalogMod;
let wsAccess: WsAccessMod;
let wsSync: WsSyncMod;
let wsBrowse: WsBrowseMod;
let filePicker: FilePickerMod;
let sessionManagerMod: SessionManagerMod;
let sessionsContract: SessionsContractMod;
let sessionAccess: SessionAccessMod;
let digestMod: DigestMod;
let digestContract: DigestContractMod;
let digestTypes: DigestTypesMod;
let digestAccess: DigestAccessMod;
let subagentTypes: SubagentTypesMod;
let forkContract: ForkContractMod;
let forkTypes: ForkTypesMod;
let titleContract: TitleContractMod;
let pinContract: PinContractMod;
let archiveTypes: ArchiveTypesMod;
let instructionsContract: InstructionsContractMod;
let transcriptContract: TranscriptContractMod;
let chatQueueMod: ChatQueueMod;
let chatQueueContract: ChatQueueContractMod;
let composerContract: ComposerContractMod;
let chatControlContract: ChatControlContractMod;
let chatRewindContract: ChatRewindContractMod;
let codexPlanContract: CodexPlanContractMod;
let modelSelectionContract: ModelSelectionContractMod;
let modelFavoritesContract: ModelFavoritesContractMod;
let skillsContract: SkillsContractMod;
let slashCommandsContract: SlashCommandsContractMod;
let interactionMod: InteractionMod;
let llmMod: LlmMod;
let llmAccessMod: LlmAccessMod;
let terminalContract: TerminalContractMod;
let mcpContract: McpContractMod;
let providerManagerContract: ProviderManagerContractMod;
let scratchContract: ScratchContractMod;
let imageContract: ImageContractMod;
let extHostRpc: ExtHostRpcMod;
let tokenUsageContract: TokenUsageContractMod;
let searchContract: SearchContractMod;
let presetMod: PresetMod;

let TestPrincipal: new () => AccessPrincipal & { readonly id: string };

const cleanups: Array<() => Promise<void> | void> = [];

beforeAll(async () => {
  modules = await createHarnessModules();
  [
    web,
    access,
    di,
    variants,
    transport,
    direct,
    rpc,
    stream,
    stateSync,
    sqlite,
    gatewayMod,
    gatewayAccess,
    identityMod,
    fsMod,
    fsAccess,
    catalogMod,
    wsAccess,
    wsSync,
    wsBrowse,
    filePicker,
    sessionManagerMod,
    sessionsContract,
    sessionAccess,
    digestMod,
    digestContract,
    digestTypes,
    digestAccess,
    subagentTypes,
    forkContract,
    forkTypes,
    titleContract,
    pinContract,
    archiveTypes,
    instructionsContract,
    transcriptContract,
    chatQueueMod,
    chatQueueContract,
    composerContract,
    chatControlContract,
    chatRewindContract,
    codexPlanContract,
    modelSelectionContract,
    modelFavoritesContract,
    skillsContract,
    slashCommandsContract,
    interactionMod,
    llmMod,
    llmAccessMod,
    terminalContract,
    mcpContract,
    providerManagerContract,
    scratchContract,
    imageContract,
    extHostRpc,
    tokenUsageContract,
    searchContract,
    presetMod,
  ] = await Promise.all([
    modules.load<WebScopeMod>("/apps/web/src/server/scope.ts"),
    modules.load<AccessMod>("/packages/access/src/index.ts"),
    modules.load<DiMod>("/packages/di/src/index.ts"),
    modules.load<VariantsMod>("/packages/variants/src/index.ts"),
    modules.load<TransportMod>("/packages/transport/src/index.ts"),
    modules.load<DirectMod>("/packages/transport-direct/src/index.ts"),
    modules.load<RpcMod>("/packages/rpc/src/index.ts"),
    modules.load<StreamMod>("/packages/stream/src/index.ts"),
    modules.load<StateSyncMod>("/packages/state-sync/src/index.ts"),
    modules.load<SqliteMod>("/packages/sqlite/src/index.ts"),
    modules.load<GatewayMod>("/packages/gateway/src/index.ts"),
    modules.load<GatewayAccessMod>("/packages/gateway/src/access.ts"),
    modules.load<IdentityMod>("/packages/harness-identity/src/index.ts"),
    modules.load<FsMod>("/packages/fs/src/index.ts"),
    modules.load<FsAccessMod>("/packages/fs/src/access.ts"),
    modules.load<CatalogMod>("/packages/workspace-catalog/src/index.ts"),
    modules.load<WsAccessMod>("/packages/workspace-catalog/src/access.ts"),
    modules.load<WsSyncMod>("/packages/workspace-fs/src/contract.ts"),
    modules.load<WsBrowseMod>("/packages/workspace-fs/src/rpc.ts"),
    modules.load<FilePickerMod>("/packages/workspace-fs/src/file-picker-contract.ts"),
    modules.load<SessionManagerMod>("/packages/session-manager/src/index.ts"),
    modules.load<SessionsContractMod>("/packages/session-manager/src/contract.ts"),
    modules.load<SessionAccessMod>("/packages/session-manager/src/access.ts"),
    modules.load<DigestMod>("/packages/session-digest/src/index.ts"),
    modules.load<DigestContractMod>("/packages/session-digest/src/contract.ts"),
    modules.load<DigestTypesMod>("/packages/session-digest/src/types.ts"),
    modules.load<DigestAccessMod>("/packages/session-digest/src/access.ts"),
    modules.load<SubagentTypesMod>("/packages/subagent/src/types.ts"),
    modules.load<ForkContractMod>("/packages/session-fork/src/contract.ts"),
    modules.load<ForkTypesMod>("/packages/session-fork/src/types.ts"),
    modules.load<TitleContractMod>("/packages/session-title/src/contract.ts"),
    modules.load<PinContractMod>("/packages/session-pin/src/contract.ts"),
    modules.load<ArchiveTypesMod>("/packages/session-archive/src/types.ts"),
    modules.load<InstructionsContractMod>("/packages/session-instructions/src/contract.ts"),
    modules.load<TranscriptContractMod>("/packages/chat-transcript/src/contract.ts"),
    modules.load<ChatQueueMod>("/packages/chat-queue/src/index.ts"),
    modules.load<ChatQueueContractMod>("/packages/chat-queue/src/contract.ts"),
    modules.load<ComposerContractMod>("/packages/chat-composer/src/contract.ts"),
    modules.load<ChatControlContractMod>("/packages/chat-control/src/contract.ts"),
    modules.load<ChatRewindContractMod>("/packages/chat-rewind/src/contract.ts"),
    modules.load<CodexPlanContractMod>("/packages/codex-plan/src/contract.ts"),
    modules.load<ModelSelectionContractMod>("/packages/model-selection/src/contract.ts"),
    modules.load<ModelFavoritesContractMod>("/packages/model-favorites/src/contract.ts"),
    modules.load<SkillsContractMod>("/packages/skills/src/contract.ts"),
    modules.load<SlashCommandsContractMod>("/packages/slash-commands/src/contract.ts"),
    modules.load<InteractionMod>("/packages/user-interaction/src/index.ts"),
    modules.load<LlmMod>("/packages/llm/src/index.ts"),
    modules.load<LlmAccessMod>("/packages/llm/src/access.ts"),
    modules.load<TerminalContractMod>("/packages/terminal/src/contract.ts"),
    modules.load<McpContractMod>("/packages/mcp/src/contract.ts"),
    modules.load<ProviderManagerContractMod>("/packages/provider-manager/src/contract.ts"),
    modules.load<ScratchContractMod>("/packages/scratch-workspace/src/contract.ts"),
    modules.load<ImageContractMod>("/packages/image-storage/src/contract.ts"),
    modules.load<ExtHostRpcMod>("/packages/vscode-ext-host/src/rpc.ts"),
    modules.load<TokenUsageContractMod>("/packages/token-usage/src/contract.ts"),
    modules.load<SearchContractMod>("/packages/session-search/src/contract.ts"),
    modules.load<PresetMod>("/packages/agent-preset/src/index.ts"),
  ]);

  @variants.variant("test:pr3b:principal")
  class Principal extends access.AccessPrincipal {
    declare readonly id: string;
  }
  TestPrincipal = Principal;
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await modules.close();
});

const sid = (id: string) => id as SessionId;
const wid = (id: string) => id as WorkspaceId;
const principal = (id: string) =>
  (TestPrincipal as unknown as { create(props: { id: string }): AccessPrincipal }).create({ id });
const owner = () => access.OwnerAccessPrincipal.create();
const sessionRes = (id: SessionId | string) =>
  sessionAccess.SessionAccessResource.create({ sessionId: sid(String(id)) });
const workspaceRes = (id: WorkspaceId | string) =>
  wsAccess.WorkspaceAccessResource.create({ workspaceId: wid(String(id)) });
const grant = (
  path: readonly AccessResource[],
  capabilities: AccessGrant["capabilities"],
  constraints?: AccessGrant["constraints"],
) => access.AccessGrant.create({ path, capabilities, ...(constraints ? { constraints } : {}) });

function makeMeta(
  grants: readonly AccessGrant[],
  who: AccessPrincipal = access.AnonymousAccessPrincipal.create(),
): TransportMeta {
  return new transport.TransportMeta().set(
    access.transportAuthorityField,
    access.AccessAuthority.create({ principal: who, grants }),
  );
}

function makeOwnerMeta(): TransportMeta {
  return new transport.TransportMeta().set(
    access.transportAuthorityField,
    access.AccessAuthority.full(owner()),
  );
}

async function bootServer() {
  const keyDir = mkdtempSync(join(tmpdir(), "pr3b-secret-"));
  cleanups.push(() => rmSync(keyDir, { recursive: true, force: true }));
  const keyFile = join(keyDir, "secret.key");
  writeFileSync(keyFile, Buffer.alloc(32, 7));
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", keyFile);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const scope = web.createServerScope({ mockLlm: true });
  cleanups.push(() => scope.dispose());
  await scope.ready();
  const addWorkspace = (
    id: string,
    name: string,
    folders: readonly InstanceType<FsMod["OsFsPath"]>[],
  ) => {
    const ws = { id: wid(id), name, executors: [{ folders }] };
    scope.get(catalogMod.WorkspaceCatalog).host.items.push(ws);
    return ws;
  };
  return {
    scope,
    serverTransport: scope.get(transport.ServerTransport),
    selfId: scope.get(identityMod.HarnessIdentityService).id,
    workspaces: scope.get(catalogMod.WorkspaceCatalog),
    addWorkspace,
    sessions: scope.get(sessionManagerMod.SessionManager),
    digests: scope.get(digestMod.SessionDigestStore),
    interactions: scope.get(interactionMod.InteractionHostService),
    db: scope.get(sqlite.SqliteService),
  };
}

function makeClientScope(
  serverTransport: InstanceType<TransportMod["ServerTransport"]>,
  meta: TransportMeta,
  sessionScopeId?: string,
) {
  const clientScope = di.Scope.createRoot();
  cleanups.push(() => clientScope.dispose());
  clientScope.provideAll([
    [
      transport.TransportClient,
      sessionScopeId !== undefined
        ? new direct.DirectTransportClient(serverTransport, meta).childScope(sessionScopeId)
        : di.createDescriptor(direct.DirectTransportClient, serverTransport, meta),
    ],
    rpc.RpcClientService,
    stream.StreamClientService,
    stateSync.StateSyncClientService,
  ]);
  return clientScope;
}

describe("PR 3B contract guards, StateSync projections, symlink containment, and provenance", () => {
  it("(a) enforces Default-Deny AllAccessCapabilities on unregistered admin contracts and GatewayRouter root routes", async () => {
    const srv = await bootServer();
    const tmpDir = mkdtempSync(join(tmpdir(), "pr3b-admin-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const ws = srv.addWorkspace("w-admin", "W1", [
      fsMod.OsFsPath.create({ harnessId: srv.selfId, path: realpathSync(tmpDir) }),
    ]);

    const scopedMeta = makeMeta(
      [
        grant(
          [workspaceRes(ws.id)],
          [
            sessionAccess.SessionManageCapability.create(),
            sessionAccess.SessionCreateCapability.create(),
            fsAccess.FsWriteCapability.create(),
          ],
        ),
      ],
      principal("scoped-collab"),
    );
    const ownerMeta = makeOwnerMeta();

    const scopedClient = makeClientScope(srv.serverTransport, scopedMeta);
    const ownerClient = makeClientScope(srv.serverTransport, ownerMeta);

    const useScopedRpc = <C extends Parameters<InstanceType<RpcMod["RpcClientService"]>["use"]>[0]>(
      c: C,
    ) => scopedClient.run(() => scopedClient.get(rpc.RpcClientService).use(c))!;
    const useOwnerRpc = <C extends Parameters<InstanceType<RpcMod["RpcClientService"]>["use"]>[0]>(
      c: C,
    ) => ownerClient.run(() => ownerClient.get(rpc.RpcClientService).use(c))!;

    // Unregistered admin RPC contracts fail closed with Forbidden:
    await expect(useScopedRpc(terminalContract.TerminalRpcContract).list()).rejects.toThrow(
      "Forbidden:",
    );
    await expect(useScopedRpc(mcpContract.McpContract).list()).rejects.toThrow("Forbidden:");
    await expect(
      useScopedRpc(providerManagerContract.ProviderManagerContract).remove({
        id: "p1" as never,
        revision: "r1",
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      useScopedRpc(filePicker.FilePickerRpcContract).list({ path: tmpDir }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      useScopedRpc(wsBrowse.WorkspaceBrowseRpcContract).setSessionRoots({
        sessionId: "s1",
        roots: [],
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(useScopedRpc(scratchContract.ScratchWorkspaceRpcContract).ensure()).rejects.toThrow(
      "Forbidden:",
    );
    await expect(
      useScopedRpc(imageContract.ImageRpcContract).read({ id: "deadbeef" as never }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      useScopedRpc(modelFavoritesContract.ModelFavoritesRpcContract).set({
        model: { provider: "mock", id: "m1" },
        starred: true,
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      useScopedRpc(tokenUsageContract.TokenUsageRpcContract).reprice({}),
    ).rejects.toThrow("Forbidden:");
    await expect(
      useScopedRpc(searchContract.SessionSearchRpcContract).rebuildIndex(),
    ).rejects.toThrow("Forbidden:");

    // Unregistered StateSync read/write routes also fail closed:
    await expect(
      transport.dispatchServerStream(
        srv.serverTransport,
        mcpContract.McpStateSyncContract.endpoints.revision.streamRoute,
        { meta: scopedMeta },
      )[Symbol.asyncIterator]().next(),
    ).rejects.toThrow("Forbidden:");
    await expect(
      transport.dispatchServerStream(
        srv.serverTransport,
        providerManagerContract.ProviderManagerStateSyncContract.endpoints.providers.streamRoute,
        { meta: scopedMeta },
      )[Symbol.asyncIterator]().next(),
    ).rejects.toThrow("Forbidden:");
    await expect(
      transport.dispatchServerCall(
        srv.serverTransport,
        wsSync.WorkspaceStateSyncContract.endpoints.items.writeRoute!,
        { body: JSON.stringify([]), meta: scopedMeta },
      ),
    ).rejects.toThrow("Forbidden:");

    // Explicitly guarded read-only endpoints succeed for scoped callers, while startSession fails closed:
    await expect(
      useScopedRpc(extHostRpc.ExtHostRpcContract).getContributions({}),
    ).resolves.toEqual([]);
    await expect(
      transport.dispatchServerCall(srv.serverTransport, "rpc:extHost.startSession", {
        body: JSON.stringify({}),
        meta: scopedMeta,
      }),
    ).rejects.toThrow("Forbidden:");

    // Owner with AllAccessCapabilities succeeds on admin contracts:
    await expect(useOwnerRpc(terminalContract.TerminalRpcContract).list()).resolves.toEqual([]);
    await expect(useOwnerRpc(mcpContract.McpContract).list()).resolves.toEqual([]);

    // GatewayRouter.gatewayTransport enforces Default-Deny AllAccessCapabilities on unregistered gateway-root routes:
    const customGatewayRpc = rpc.defineRpcContract("gatewayAdminProbe", {
      secret: rpc.rpc.call(z.void(), z.string()),
    });
    const registry = gatewayMod.createHarnessRegistry();
    registry.register({
      meta: { harnessId: srv.selfId, name: "local", kind: "local", status: "connected" },
      resolveRuntime: async () => srv.serverTransport,
    });
    registry.setDefault(srv.selfId);
    const router = gatewayMod.createGatewayRouter(registry);
    cleanups.push(() => router.dispose());

    const extraGatewayScope = di.Scope.createRoot();
    cleanups.push(() => extraGatewayScope.dispose());
    class BorrowedRouterTransport extends transport.ServerTransport {
      constructor() {
        super(undefined, undefined, false);
        return router.gatewayTransport;
      }
    }
    extraGatewayScope.provideAll([
      [transport.ServerTransport, BorrowedRouterTransport],
      rpc.RpcServerService,
    ]);
    extraGatewayScope.setup(() => {
      di.inject(rpc.RpcServerService).useHandlers(customGatewayRpc, {
        secret: () => "top-secret",
      });
    });
    await extraGatewayScope.ready();

    const scopedPeer = {
      surfaceId: "peer-scoped",
      authority: access.AccessAuthority.create({
        principal: principal("scoped-peer"),
        grants: [
          grant(
            [gatewayAccess.HarnessAccessResource.create({ harnessId: srv.selfId }), workspaceRes(ws.id)],
            [sessionAccess.SessionReadCapability.create()],
          ),
        ],
      }),
    };
    const ownerPeer = {
      surfaceId: "peer-owner",
      authority: access.AccessAuthority.full(owner()),
    };

    await expect(
      router.call(scopedPeer, undefined, customGatewayRpc.endpoints.secret.route),
    ).rejects.toThrow("Forbidden:");
    await expect(
      router.call(ownerPeer, undefined, customGatewayRpc.endpoints.secret.route),
    ).resolves.toBe(JSON.stringify("top-secret"));
  });

  it("(b) enforces SessionRead/SessionPrompt/SessionControl/SessionManage gates, StateSync projections, and ApprovalInteraction vs UserInputInteraction", async () => {
    const srv = await bootServer();
    const dir1 = realpathSync(mkdtempSync(join(tmpdir(), "pr3b-ws1-")));
    const dir2 = realpathSync(mkdtempSync(join(tmpdir(), "pr3b-ws2-")));
    cleanups.push(() => {
      rmSync(dir1, { recursive: true, force: true });
      rmSync(dir2, { recursive: true, force: true });
    });
    const root1 = fsMod.OsFsPath.create({ harnessId: srv.selfId, path: dir1 });
    const root2 = fsMod.OsFsPath.create({ harnessId: srv.selfId, path: dir2 });
    const w1 = srv.addWorkspace("w1", "W1", [root1]);
    const w2 = srv.addWorkspace("w2", "W2", [root2]);

    // S1 (non-draft codex session in W1, carrying both root1 and unauthorized root2 in workspaceRootsField)
    const s1 = sid("s-shared");
    srv.digests.get(s1).set(digestTypes.sessionWorkspaceIdField, w1.id);
    srv.digests
      .get(s1)
      .set(presetMod.sessionPresetField, srv.scope.get(presetMod.AgentPresetRegistry).presets.get("codex" as never)!);
    srv.digests.get(s1).set(wsBrowse.workspaceRootsField, [root1, root2]);
    await srv.sessions.create({ id: s1, draft: false });

    // S2 (private session in W1)
    const s2 = sid("s-private");
    srv.digests.get(s2).set(digestTypes.sessionWorkspaceIdField, w1.id);
    await srv.sessions.create({ id: s2, draft: false });

    // Sub1 (SubagentOrigin child of S1 -> inherits S1 permissions!)
    const sub1 = sid("s-subagent");
    srv.digests.get(sub1).set(digestTypes.sessionWorkspaceIdField, w1.id);
    srv.digests
      .get(sub1)
      .set(
        digestTypes.SessionOriginField,
        subagentTypes.SubagentOrigin.create({ kind: "explore" }),
      );
    await srv.sessions.create({ id: sub1, parentId: s1, draft: false });

    // Fork1 (ForkOrigin child of S1 -> does NOT inherit S1 permissions!)
    const fork1 = sid("s-fork");
    srv.digests.get(fork1).set(digestTypes.sessionWorkspaceIdField, w1.id);
    srv.digests
      .get(fork1)
      .set(digestTypes.SessionOriginField, forkTypes.ForkOrigin.create({ forkIndex: 0 }));
    await srv.sessions.create({ id: fork1, parentId: s1, draft: false });

    await srv.scope.ready();

    // 1. Viewer with SessionRead(S1) + FsRead(W1):
    const viewerMeta = makeMeta(
      [
        grant([sessionRes(s1)], [sessionAccess.SessionReadCapability.create()]),
        grant([workspaceRes(w1.id)], [fsAccess.FsReadCapability.create()]),
      ],
      principal("viewer"),
    );
    const viewerRoot = makeClientScope(srv.serverTransport, viewerMeta);
    const viewerS1 = makeClientScope(srv.serverTransport, viewerMeta, s1);

    const viewerSessionsSync = viewerRoot.run(() =>
      viewerRoot.get(stateSync.StateSyncClientService).use(sessionsContract.SessionsStateSyncContract),
    )!;
    const viewerDigestsSync = viewerRoot.run(() =>
      viewerRoot
        .get(stateSync.StateSyncClientService)
        .use(digestContract.SessionDigestStateSyncContract),
    )!;
    await expect.poll(() => viewerSessionsSync.items.synced && viewerDigestsSync.digests.synced).toBe(
      true,
    );

    expect(viewerSessionsSync.items.items.map((x) => x.id).sort()).toEqual([s1, sub1].sort());
    expect([...viewerDigestsSync.digests.items.keys()].sort()).toEqual([s1, sub1].sort());
    // Unauthorized root2 is stripped from S1's projected digest while authorized root1 remains!
    const projectedS1Digest = digestTypes.SessionDigest.deserialize(
      viewerDigestsSync.digests.items.get(s1),
    );
    expect(projectedS1Digest.get(wsBrowse.workspaceRootsField)?.map((p) => p.path)).toEqual([
      root1.path,
    ]);

    // Viewer granted ONLY Fork1 (without S1) sees Fork1 with parentId stripped so private S1 is not leaked!
    const forkOnlyMeta = makeMeta(
      [grant([sessionRes(fork1)], [sessionAccess.SessionReadCapability.create()])],
      principal("fork-viewer"),
    );
    const forkOnlyRoot = makeClientScope(srv.serverTransport, forkOnlyMeta);
    const forkOnlySync = forkOnlyRoot.run(() =>
      forkOnlyRoot
        .get(stateSync.StateSyncClientService)
        .use(sessionsContract.SessionsStateSyncContract),
    )!;
    await expect.poll(() => forkOnlySync.items.synced).toBe(true);
    expect(forkOnlySync.items.items).toEqual([{ id: fork1 }]);

    // Viewer can read transcript, sees empty skills & slashCommands projections, and is denied mutations:
    const viewerTranscript = viewerS1.run(() =>
      viewerS1.get(rpc.RpcClientService).use(transcriptContract.ChatTranscriptRpcContract),
    )!;
    await expect(viewerTranscript.loadMessages()).resolves.toMatchObject({ entries: [] });

    const viewerSkills = viewerS1.run(() =>
      viewerS1.get(stateSync.StateSyncClientService).use(skillsContract.SkillsStateSyncContract),
    )!;
    const viewerSlash = viewerS1.run(() =>
      viewerS1
        .get(stateSync.StateSyncClientService)
        .use(slashCommandsContract.SlashCommandsStateSyncContract),
    )!;
    await expect.poll(() => viewerSkills.skills.synced && viewerSlash.commands.synced).toBe(true);
    expect(viewerSkills.skills.value).toEqual([]);
    expect(viewerSlash.commands.value).toEqual([]);

    const viewerQueue = viewerS1.run(() =>
      viewerS1.get(rpc.RpcClientService).use(chatQueueContract.ChatQueueRpcContract),
    )!;
    const viewerComposer = viewerS1.run(() =>
      viewerS1.get(rpc.RpcClientService).use(composerContract.ComposerDraftRpcContract),
    )!;
    await expect(
      viewerQueue.push({
        target: "queue",
        messages: [llmMod.UserMessage.create({ content: [llmMod.TextBlock.create({ text: "hi" })] })],
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(viewerComposer.set({ blocks: [] })).rejects.toThrow("Forbidden:");

    // 2. Prompt collaborator (SessionPrompt on S1):
    const promptUser = principal("prompter");
    const promptMeta = makeMeta(
      [grant([sessionRes(s1)], [sessionAccess.SessionPromptCapability.create()])],
      promptUser,
    );
    const promptRoot = makeClientScope(srv.serverTransport, promptMeta);
    const promptS1 = makeClientScope(srv.serverTransport, promptMeta, s1);

    const promptComposer = promptS1.run(() =>
      promptS1.get(rpc.RpcClientService).use(composerContract.ComposerDraftRpcContract),
    )!;
    await expect(
      promptComposer.set({ blocks: [llmMod.TextBlock.create({ text: "draft-ok" })] }),
    ).resolves.toBeUndefined();

    // Plain UserInputInteraction vs ApprovalInteraction:
    const s1Interaction = srv.sessions.sessions
      .get(s1)!
      .scope.get(interactionMod.SessionInteractionService);

    const plainPromise = s1Interaction.request(
      interactionMod.UserInputInteraction.create({
        questions: [{ id: "q1", question: "Pick?", options: [{ label: "Yes" }] }],
      }),
    );
    const approvalPromise = s1Interaction.request(
      interactionMod.ApprovalInteraction.create({
        questions: [{ id: "a1", question: "Approve command?", options: [{ label: "Allow" }] }],
      }),
    );
    await expect.poll(() => s1Interaction.pending.value.length).toBe(2);
    const plainEntry = s1Interaction.pending.value.find(
      (e) => !(e.request instanceof interactionMod.ApprovalInteraction),
    )!;
    const approvalEntry = s1Interaction.pending.value.find(
      (e) => e.request instanceof interactionMod.ApprovalInteraction,
    )!;

    const promptInteractionRpc = promptRoot.run(() =>
      promptRoot.get(rpc.RpcClientService).use(interactionMod.InteractionRpcContract),
    )!;
    // SessionPrompt CAN resolve plain UserInputInteraction:
    await expect(
      promptInteractionRpc.resolve({
        id: plainEntry.id,
        result: { status: "resolved", data: { answers: [{ id: "q1", selected: ["Yes"] }] } },
      }),
    ).resolves.toBe(true);
    await expect(plainPromise).resolves.toMatchObject({ status: "resolved" });

    // SessionPrompt CANNOT resolve ApprovalInteraction!
    await expect(
      promptInteractionRpc.resolve({
        id: approvalEntry.id,
        result: { status: "resolved", data: { answers: [{ id: "a1", selected: ["Allow"] }] } },
      }),
    ).rejects.toThrow("Forbidden:");

    // SessionPrompt CANNOT abort, switch plan mode, configure model, or write workspace instructions:
    await expect(
      promptS1.run(() => promptS1.get(rpc.RpcClientService).use(chatControlContract.ChatControlRpcContract))!.abort(),
    ).rejects.toThrow("Forbidden:");
    await expect(
      promptS1
        .run(() => promptS1.get(rpc.RpcClientService).use(codexPlanContract.CodexPlanRpcContract))!
        .setMode({ mode: "plan" }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      promptS1
        .run(() =>
          promptS1.get(rpc.RpcClientService).use(modelSelectionContract.ModelSelectionRpcContract),
        )!
        .configure({ modelId: "mock" as never }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      promptRoot
        .run(() =>
          promptRoot
            .get(rpc.RpcClientService)
            .use(instructionsContract.SessionInstructionsRpcContract),
        )!
        .set({ workspaceId: w1.id, instructions: "pwn" }),
    ).rejects.toThrow("Forbidden:");

    // 3. Controller (SessionControl on S1) CAN resolve ApprovalInteraction & switch plan mode, CANNOT manage (rename/rewind/remove):
    const controlUser = principal("controller");
    const controlMeta = makeMeta(
      [grant([sessionRes(s1)], [sessionAccess.SessionControlCapability.create()])],
      controlUser,
    );
    const controlRoot = makeClientScope(srv.serverTransport, controlMeta);
    const controlS1 = makeClientScope(srv.serverTransport, controlMeta, s1);

    await expect(
      controlRoot
        .run(() => controlRoot.get(rpc.RpcClientService).use(interactionMod.InteractionRpcContract))!
        .resolve({
          id: approvalEntry.id,
          result: { status: "resolved", data: { answers: [{ id: "a1", selected: ["Allow"] }] } },
        }),
    ).resolves.toBe(true);
    await expect(approvalPromise).resolves.toMatchObject({ status: "resolved" });

    await expect(
      controlS1
        .run(() => controlS1.get(rpc.RpcClientService).use(codexPlanContract.CodexPlanRpcContract))!
        .setMode({ mode: "plan" }),
    ).resolves.toBe("plan");
    await expect(
      controlS1.run(() =>
        controlS1.get(rpc.RpcClientService).use(chatControlContract.ChatControlRpcContract),
      )!.abort(),
    ).resolves.toBe(false);

    // Still denied SessionManage endpoints:
    await expect(
      controlRoot
        .run(() => controlRoot.get(rpc.RpcClientService).use(titleContract.SessionTitleRpcContract))!
        .rename({ id: s1, title: "nope" }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      controlRoot
        .run(() => controlRoot.get(rpc.RpcClientService).use(pinContract.SessionPinRpcContract))!
        .pin({ id: s1 }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      controlS1
        .run(() => controlS1.get(rpc.RpcClientService).use(chatRewindContract.ChatRewindRpcContract))!
        .rewind({ messageId: "m0" as never }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      controlRoot
        .run(() => controlRoot.get(rpc.RpcClientService).use(archiveTypes.SessionArchiveRpcContract))!
        .archive({ id: s1 }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      controlRoot
        .run(() => controlRoot.get(rpc.RpcClientService).use(sessionsContract.SessionsRpcContract))!
        .remove({ id: s1 }),
    ).rejects.toThrow("Forbidden:");

    // 4. Manager (SessionManage on S1) CAN rename & pin:
    const manageMeta = makeMeta(
      [grant([sessionRes(s1)], [sessionAccess.SessionManageCapability.create()])],
      principal("manager"),
    );
    const manageRoot = makeClientScope(srv.serverTransport, manageMeta);
    await expect(
      manageRoot
        .run(() => manageRoot.get(rpc.RpcClientService).use(titleContract.SessionTitleRpcContract))!
        .rename({ id: s1, title: "Renamed by manager" }),
    ).resolves.toBeUndefined();
    await expect(
      manageRoot
        .run(() => manageRoot.get(rpc.RpcClientService).use(pinContract.SessionPinRpcContract))!
        .pin({ id: s1 }),
    ).resolves.toBeUndefined();
  });

  it("(c) enforces 3-step lexical + realpath symlink containment on FsRpc/FsStream/WorkspaceBrowseRpc and projects effectiveFolders", async () => {
    const srv = await bootServer();
    const baseTmp = realpathSync(mkdtempSync(join(tmpdir(), "pr3b-fs-")));
    cleanups.push(() => rmSync(baseTmp, { recursive: true, force: true }));

    const wsDir = join(baseTmp, "workspace");
    const publicDir = join(wsDir, "public");
    const privateDir = join(wsDir, "private");
    const outsideDir = join(baseTmp, "outside");
    mkdirSync(publicDir, { recursive: true });
    mkdirSync(privateDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    writeFileSync(join(publicDir, "ok.txt"), "public-content");
    writeFileSync(join(privateDir, "secret.env"), "PRIVATE_TOKEN=123");
    writeFileSync(join(outsideDir, "escape.txt"), "OUTSIDE_HOST_SECRET");

    // External file symlink, external directory symlink, and intra-workspace cross-subdirectory symlink:
    symlinkSync(join(outsideDir, "escape.txt"), join(publicDir, "ext_file_link"));
    symlinkSync(outsideDir, join(publicDir, "ext_dir_link"));
    symlinkSync("../private/secret.env", join(publicDir, "intra_link"));

    const wsRoot = fsMod.OsFsPath.create({ harnessId: srv.selfId, path: wsDir });
    const otherDir = join(baseTmp, "other-ws");
    mkdirSync(otherDir, { recursive: true });
    const otherRoot = fsMod.OsFsPath.create({ harnessId: srv.selfId, path: otherDir });

    const w1 = srv.addWorkspace("w1", "W1", [wsRoot]);
    srv.addWorkspace("w2", "W2", [otherRoot]);

    const publicSubResource = fsAccess.FsAccessResource.create({
      path: wsRoot.join("public"),
    });

    // Live TransportMeta starting with read+write on W1/public ONLY:
    const liveMeta = makeMeta(
      [
        grant(
          [publicSubResource],
          [fsAccess.FsReadCapability.create(), fsAccess.FsWriteCapability.create()],
        ),
      ],
      principal("sub-editor"),
    );
    const client = makeClientScope(srv.serverTransport, liveMeta);
    const fsRpc = client.run(() => client.get(rpc.RpcClientService).use(fsMod.FsRpcContract))!;
    const fsStream = client.run(() =>
      client.get(stream.StreamClientService).use(fsMod.FsStreamContract),
    )!;
    const browseRpc = client.run(() =>
      client.get(rpc.RpcClientService).use(wsBrowse.WorkspaceBrowseRpcContract),
    )!;
    const wsStateSync = client.run(() =>
      client.get(stateSync.StateSyncClientService).use(wsSync.WorkspaceStateSyncContract),
    )!;

    // Direct subpath FsAccessResource(wsRoot.join("public")) grant hides workspace catalog entries:
    await expect.poll(() => wsStateSync.items.synced).toBe(true);
    expect(wsStateSync.items.items).toEqual([]);

    // Contained read & non-existent nested file creation (ENOENT ancestor realpath walk) succeed:
    const okRead = await fsRpc.read({ path: wsRoot.join("public/ok.txt") });
    expect(okRead.ok).toBe(true);
    if (okRead.ok) {
      expect(new TextDecoder().decode(okRead.value.bytes)).toBe("public-content");
    }
    expect((await fsRpc.mkdir({ path: wsRoot.join("public/nested") })).ok).toBe(true);
    const newWrite = await fsRpc.write({
      path: wsRoot.join("public/nested/created.txt"),
      bytes: new TextEncoder().encode("fresh"),
      create: true,
      overwrite: true,
    });
    expect(newWrite.ok).toBe(true);

    // Sibling private directory is rejected at lexical/containment gate:
    await expect(fsRpc.read({ path: wsRoot.join("private/secret.env") })).rejects.toThrow(
      "Forbidden:",
    );

    // Symlink escapes (external file, external dir + ENOENT child, intra-workspace ../private) ALL fail closed!
    await expect(fsRpc.read({ path: wsRoot.join("public/ext_file_link") })).rejects.toThrow(
      "Forbidden:",
    );
    await expect(fsRpc.stat({ path: wsRoot.join("public/ext_file_link") })).rejects.toThrow(
      "Forbidden:",
    );
    await expect(fsRpc.read({ path: wsRoot.join("public/intra_link") })).rejects.toThrow(
      "Forbidden:",
    );
    await expect(
      fsRpc.write({
        path: wsRoot.join("public/ext_dir_link/pwned.txt"),
        bytes: new Uint8Array([1]),
        create: true,
        overwrite: true,
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      browseRpc.readDir({
        root: wsRoot.join("public"),
        dir: wsRoot.join("public/ext_dir_link"),
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      browseRpc.searchFiles({
        root: wsRoot.join("public/ext_dir_link"),
        query: "escape",
      }),
    ).rejects.toThrow("Forbidden:");

    // parent-only + forbidRootMount on delete & rename:
    // 1) Deleting/renaming through external symlink directory fails closed:
    await expect(
      fsRpc.delete({ path: wsRoot.join("public/ext_dir_link/escape.txt") }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      fsRpc.rename({
        from: wsRoot.join("public/ok.txt"),
        to: wsRoot.join("public/ext_dir_link/stolen.txt"),
      }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      fsRpc.rename({
        from: wsRoot.join("public/ok.txt"),
        to: wsRoot.join("private/stolen.txt"),
      }),
    ).rejects.toThrow("Forbidden:");

    // 2) Deleting the leaf symlink itself inside authorized public/ SUCCEEDS without deleting outside target!
    const unlinkRes = await fsRpc.delete({ path: wsRoot.join("public/ext_file_link") });
    expect(unlinkRes.ok).toBe(true);
    expect(existsSync(join(outsideDir, "escape.txt"))).toBe(true);

    // 3) Dangling symlink write escape is blocked while deleting the dangling symlink itself succeeds!
    symlinkSync(join(outsideDir, "dangling-pwn.txt"), join(publicDir, "dangling_link"));
    await expect(
      fsRpc.write({
        path: wsRoot.join("public/dangling_link"),
        bytes: new TextEncoder().encode("escaped"),
        create: true,
        overwrite: true,
      }),
    ).rejects.toThrow("Forbidden:");
    expect(existsSync(join(outsideDir, "dangling-pwn.txt"))).toBe(false);
    const unlinkDangling = await fsRpc.delete({ path: wsRoot.join("public/dangling_link") });
    expect(unlinkDangling.ok).toBe(true);

    // 4) Even with full FsWrite on WorkspaceAccessResource(w1.id), deleting root mount wsRoot is forbidden,
    //    while WorkspaceStateSync projects [w1] and hides w2!
    const fullWsWriteMeta = makeMeta(
      [grant([workspaceRes(w1.id)], [fsAccess.FsWriteCapability.create()])],
      principal("ws-writer"),
    );
    const fullWsClient = makeClientScope(srv.serverTransport, fullWsWriteMeta);
    const fullWsFsRpc = fullWsClient.run(() =>
      fullWsClient.get(rpc.RpcClientService).use(fsMod.FsRpcContract),
    )!;
    const fullWsStateSync = fullWsClient.run(() =>
      fullWsClient.get(stateSync.StateSyncClientService).use(wsSync.WorkspaceStateSyncContract),
    )!;
    await expect.poll(() => fullWsStateSync.items.synced).toBe(true);
    expect(fullWsStateSync.items.items.map((w) => w.id)).toEqual([w1.id]);
    await expect(fullWsFsRpc.delete({ path: wsRoot, recursive: true })).rejects.toThrow(
      "Forbidden:",
    );

    // 5) Symlinked workspace root allows FsReadCapability on WorkspaceAccessResource(wSym.id) via both symlink and physical paths!
    const symWsPath = join(baseTmp, "sym-ws");
    symlinkSync(wsDir, symWsPath);
    const symWsRoot = fsMod.OsFsPath.create({ harnessId: srv.selfId, path: symWsPath });
    const wSym = srv.addWorkspace("w-sym", "WSym", [symWsRoot]);
    const symReaderMeta = makeMeta(
      [grant([workspaceRes(wSym.id)], [fsAccess.FsReadCapability.create()])],
      principal("sym-reader"),
    );
    const symClient = makeClientScope(srv.serverTransport, symReaderMeta);
    const symFsRpc = symClient.run(() =>
      symClient.get(rpc.RpcClientService).use(fsMod.FsRpcContract),
    )!;
    const readViaSym = await symFsRpc.read({ path: symWsRoot.join("public/ok.txt") });
    expect(readViaSym.ok).toBe(true);
    if (readViaSym.ok) {
      expect(new TextDecoder().decode(readViaSym.value.bytes)).toBe("public-content");
    }
    const readViaPhysical = await symFsRpc.read({ path: wsRoot.join("public/ok.txt") });
    expect(readViaPhysical.ok).toBe(true);
    if (readViaPhysical.ok) {
      expect(new TextDecoder().decode(readViaPhysical.value.bytes)).toBe("public-content");
    }

    // 6) Downgrading liveMeta to read-only clamps capabilities.write & stat.writable, and revoking aborts watch!
    liveMeta.set(
      access.transportAuthorityField,
      access.AccessAuthority.create({
        principal: principal("sub-editor"),
        grants: [grant([publicSubResource], [fsAccess.FsReadCapability.create()])],
      }),
    );
    const roCaps = await fsRpc.capabilities({ path: wsRoot.join("public/ok.txt") });
    expect(roCaps).toEqual({
      ok: true,
      value: { read: true, write: false, watch: true, listDir: true },
    });
    const roStat = await fsRpc.stat({ path: wsRoot.join("public/ok.txt") });
    expect(roStat.ok && roStat.value.writable).toBe(false);

    // Start watch stream while read-authorized, then revoke authority -> stream aborts with Forbidden:!
    const watchIter = fsStream
      .watch({ targets: [{ path: wsRoot.join("public"), recursive: false }] })
      [Symbol.asyncIterator]();
    // Give the watch generator a tick to enter fs.watch, then revoke grants:
    await new Promise((r) => setTimeout(r, 40));
    liveMeta.set(access.transportAuthorityField, access.AccessAuthority.none());
    await expect(watchIter.next()).rejects.toThrow("Forbidden:");
  });

  it("(d) stamps server provenance (messagePrincipalField, sessionCreatorPrincipalField, resolvedBy) and strips forged wire values", async () => {
    const srv = await bootServer();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pr3b-prov-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const rootPath = fsMod.OsFsPath.create({ harnessId: srv.selfId, path: dir });
    const w1 = srv.addWorkspace("w1", "W1", [rootPath]);

    const alice = principal("alice");
    const bob = principal("bob");

    // Alice & Bob each have SessionCreate on W1 + SessionManage constrained to SessionCreatorAccessConstraint!
    const creatorScopedGrants = [
      grant([workspaceRes(w1.id)], [sessionAccess.SessionCreateCapability.create()]),
      grant(
        [workspaceRes(w1.id)],
        [sessionAccess.SessionManageCapability.create()],
        [sessionAccess.SessionCreatorAccessConstraint.create()],
      ),
    ];
    const aliceMeta = makeMeta(creatorScopedGrants, alice);
    const bobMeta = makeMeta(creatorScopedGrants, bob);
    const ownerMeta = makeOwnerMeta();

    const aliceRoot = makeClientScope(srv.serverTransport, aliceMeta);
    const bobRoot = makeClientScope(srv.serverTransport, bobMeta);

    // 1. Sequential SessionDigestRpc.init -> SessionsRpc.create stamps sessionCreatorPrincipalField = alice:
    const aliceSessionId = sid("s-alice-owned");
    await aliceRoot
      .run(() => aliceRoot.get(rpc.RpcClientService).use(digestContract.SessionDigestRpcContract))!
      .init({ id: aliceSessionId, workspaceId: w1.id });

    // Bob cannot hijack aliceSessionId before or after SessionsRpc.create, nor overwrite digest!
    await expect(
      bobRoot
        .run(() => bobRoot.get(rpc.RpcClientService).use(sessionsContract.SessionsRpcContract))!
        .create({ id: aliceSessionId, draft: true }),
    ).rejects.toThrow("Forbidden:");
    await expect(
      bobRoot
        .run(() => bobRoot.get(rpc.RpcClientService).use(digestContract.SessionDigestRpcContract))!
        .init({ id: aliceSessionId, workspaceId: w1.id }),
    ).rejects.toThrow("Forbidden:");

    await aliceRoot
      .run(() => aliceRoot.get(rpc.RpcClientService).use(sessionsContract.SessionsRpcContract))!
      .create({ id: aliceSessionId, draft: true });
    await aliceRoot
      .run(() => aliceRoot.get(rpc.RpcClientService).use(sessionsContract.SessionsRpcContract))!
      .undraft({ id: aliceSessionId });
    await srv.scope.ready();

    const stampedCreator = srv.digests
      .get(aliceSessionId)
      .get(digestAccess.sessionCreatorPrincipalField);
    expect(stampedCreator?.equals(alice)).toBe(true);

    // Alice satisfies SessionCreatorAccessConstraint (can rename), while Bob is rejected!
    await expect(
      aliceRoot
        .run(() => aliceRoot.get(rpc.RpcClientService).use(titleContract.SessionTitleRpcContract))!
        .rename({ id: aliceSessionId, title: "Alice's chat" }),
    ).resolves.toBeUndefined();
    await expect(
      bobRoot
        .run(() => bobRoot.get(rpc.RpcClientService).use(titleContract.SessionTitleRpcContract))!
        .rename({ id: aliceSessionId, title: "Bob hijack" }),
    ).rejects.toThrow("Forbidden:");

    // 2. ChatQueueRpc.push & update stamp messagePrincipalField from ctx.meta and strip forged wire metadata!
    const aliceSessionClient = makeClientScope(srv.serverTransport, aliceMeta, aliceSessionId);
    const ownerSessionClient = makeClientScope(srv.serverTransport, ownerMeta, aliceSessionId);
    const aliceQueueRpc = aliceSessionClient.run(() =>
      aliceSessionClient.get(rpc.RpcClientService).use(chatQueueContract.ChatQueueRpcContract),
    )!;
    const ownerQueueRpc = ownerSessionClient.run(() =>
      ownerSessionClient.get(rpc.RpcClientService).use(chatQueueContract.ChatQueueRpcContract),
    )!;

    // Start a held mockLlm run via pending so subsequent "queue" items remain queued for update inspection:
    const starterFromAlice = llmMod.UserMessage.create({
      content: [llmMod.TextBlock.create({ text: "start turn" })],
    });
    starterFromAlice.meta.set(llmAccessMod.messagePrincipalField, bob);
    await aliceQueueRpc.push({ target: "pending", messages: [starterFromAlice] });

    // Alice attempts to forge Bob's principal on the wire -> server overwrites with Alice!
    const forgedFromAlice = llmMod.UserMessage.create({
      content: [llmMod.TextBlock.create({ text: "hello from alice" })],
    });
    forgedFromAlice.meta.set(llmAccessMod.messagePrincipalField, bob);
    await aliceQueueRpc.push({ target: "queue", messages: [forgedFromAlice] });

    const queueService = srv.sessions.sessions
      .get(aliceSessionId)!
      .scope.get(chatQueueMod.ChatQueueService);
    expect(queueService.queueHost.items).toHaveLength(1);
    expect(
      queueService.queueHost.items[0]!.meta.get(llmAccessMod.messagePrincipalField)?.equals(alice),
    ).toBe(true);

    // Alice updates the queued message with another forged principal -> server still stamps Alice!
    const updatedFromAlice = llmMod.UserMessage.create({
      id: forgedFromAlice.id,
      content: [llmMod.TextBlock.create({ text: "edited by alice" })],
    });
    updatedFromAlice.meta.set(llmAccessMod.messagePrincipalField, bob);
    await aliceQueueRpc.update({
      target: "queue",
      id: forgedFromAlice.id,
      message: updatedFromAlice,
    });
    expect(
      queueService.queueHost.items[0]!.meta.get(llmAccessMod.messagePrincipalField)?.equals(alice),
    ).toBe(true);

    // Owner pushes a message with a forged Alice principal on the wire -> server strips messagePrincipalField!
    const forgedFromOwner = llmMod.UserMessage.create({
      content: [llmMod.TextBlock.create({ text: "hello from owner" })],
    });
    forgedFromOwner.meta.set(llmAccessMod.messagePrincipalField, alice);
    await ownerQueueRpc.push({ target: "queue", messages: [forgedFromOwner] });
    expect(queueService.queueHost.items).toHaveLength(2);
    expect(
      queueService.queueHost.items[1]!.meta.get(llmAccessMod.messagePrincipalField),
    ).toBeUndefined();

    // 3. SessionForkRpcContract.fork by alice also stamps sessionCreatorPrincipalField = alice:
    const forkedId = await aliceSessionClient
      .run(() => aliceSessionClient.get(rpc.RpcClientService).use(forkContract.SessionForkRpcContract))!
      .fork();
    expect(
      srv.digests.get(forkedId).get(digestAccess.sessionCreatorPrincipalField)?.equals(alice),
    ).toBe(true);
  });
});
