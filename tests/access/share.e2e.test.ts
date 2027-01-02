import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import type { GatewayPeer } from "../../packages/gateway/src/index.ts";
import type { RpcClient } from "../../packages/rpc/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import type {
  ShareId,
  ShareRecord,
  ShareRpcContract as ShareRpcContractType,
} from "../../packages/share/src/contract.ts";
import type { ReadonlySyncedArrayClient } from "../../packages/state-sync/src/index.ts";
import type {
  TransportCallOptions,
  TransportClient as TransportClientType,
  TransportPayload,
} from "../../packages/transport/src/index.ts";
import type { WorkspaceId } from "../../packages/workspace-catalog/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

type ReactivityMod = typeof import("reactivity");
type WebGatewayMod = typeof import("../../apps/web/src/server/gateway.ts");
type AccessMod = typeof import("../../packages/access/src/index.ts");
type AccessContractMod = typeof import("../../packages/access/src/contract.ts");
type AccessSetupsMod = typeof import("../../packages/access/src/setups.ts");
type AccessTokenMod = typeof import("../../packages/access-token/src/index.ts");
type AgentLoopMod = typeof import("../../packages/agent-loop/src/index.ts");
type AgentPresetMod = typeof import("../../packages/agent-preset/src/index.ts");
type ChatControlMod = typeof import("../../packages/chat-control/src/index.ts");
type ChatControlContractMod = typeof import("../../packages/chat-control/src/contract.ts");
type ChatControlSetupsMod = typeof import("../../packages/chat-control/src/setups.ts");
type ChatQueueMod = typeof import("../../packages/chat-queue/src/index.ts");
type ChatQueueContractMod = typeof import("../../packages/chat-queue/src/contract.ts");
type ChatQueueSetupsMod = typeof import("../../packages/chat-queue/src/setups.ts");
type ContextMod = typeof import("../../packages/context/src/index.ts");
type DiMod = typeof import("../../packages/di/src/index.ts");
type ForkTypesMod = typeof import("../../packages/session-fork/src/types.ts");
type FsMod = typeof import("../../packages/fs/src/index.ts");
type FsAccessMod = typeof import("../../packages/fs/src/access.ts");
type FsContractMod = typeof import("../../packages/fs/src/contract.ts");
type FsSetupsMod = typeof import("../../packages/fs/src/setups.ts");
type FsNodeMod = typeof import("../../packages/fs-node/src/index.ts");
type FsNodeSetupsMod = typeof import("../../packages/fs-node/src/setups.ts");
type GatewayMod = typeof import("../../packages/gateway/src/index.ts");
type GatewayAccessMod = typeof import("../../packages/gateway/src/access.ts");
type GatewayWebMod = typeof import("../../packages/gateway/src/web.ts");
type HttpAccessControlMod = typeof import("../../packages/http-access-control/src/index.ts");
type HttpSessionMod = typeof import("../../packages/http-session/src/index.ts");
type IdentityMod = typeof import("../../packages/harness-identity/src/index.ts");
type ImageStorageMod = typeof import("../../packages/image-storage/src/index.ts");
type LinkedTreeMod = typeof import("../../packages/linked-tree/src/index.ts");
type LlmMod = typeof import("../../packages/llm/src/index.ts");
type LlmAccessMod = typeof import("../../packages/llm/src/access.ts");
type ModelProviderMod = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionMod = typeof import("../../packages/model-selection/src/index.ts");
type RpcMod = typeof import("../../packages/rpc/src/index.ts");
type SessionAccessMod = typeof import("../../packages/session-manager/src/access.ts");
type SessionManagerMod = typeof import("../../packages/session-manager/src/index.ts");
type SessionManagerSetupsMod = typeof import("../../packages/session-manager/src/setups.ts");
type SessionsContractMod = typeof import("../../packages/session-manager/src/contract.ts");
type DigestMod = typeof import("../../packages/session-digest/src/index.ts");
type DigestSetupsMod = typeof import("../../packages/session-digest/src/setups.ts");
type DigestTypesMod = typeof import("../../packages/session-digest/src/types.ts");
type ShareMod = typeof import("../../packages/share/src/index.ts");
type ShareContractMod = typeof import("../../packages/share/src/contract.ts");
type ShareHttpMod = typeof import("../../packages/share/src/http.ts");
type ShareSetupsMod = typeof import("../../packages/share/src/setups.ts");
type SidechatTypesMod = typeof import("../../packages/sidechat/src/types.ts");
type SqliteMod = typeof import("../../packages/sqlite/src/index.ts");
type StateSyncMod = typeof import("../../packages/state-sync/src/index.ts");
type StreamMod = typeof import("../../packages/stream/src/index.ts");
type SubagentTypesMod = typeof import("../../packages/subagent/src/types.ts");
type TransportMod = typeof import("../../packages/transport/src/index.ts");
type VariantsMod = typeof import("../../packages/variants/src/index.ts");
type WorkspaceCatalogMod = typeof import("../../packages/workspace-catalog/src/index.ts");
type WorkspaceAccessMod = typeof import("../../packages/workspace-catalog/src/access.ts");
type WorkspaceFsSetupsMod = typeof import("../../packages/workspace-fs/src/setups.ts");
type WorkspaceSyncContractMod = typeof import("../../packages/workspace-fs/src/contract.ts");

let modules: HarnessModules;
let reactivity: ReactivityMod;
let webGateway: WebGatewayMod;
let accessMod: AccessMod;
let accessContract: AccessContractMod;
let accessSetups: AccessSetupsMod;
let accessTokenMod: AccessTokenMod;
let agentLoopMod: AgentLoopMod;
let agentPresetMod: AgentPresetMod;
let chatControlMod: ChatControlMod;
let chatControlContract: ChatControlContractMod;
let chatControlSetups: ChatControlSetupsMod;
let chatQueueMod: ChatQueueMod;
let chatQueueContract: ChatQueueContractMod;
let chatQueueSetups: ChatQueueSetupsMod;
let contextMod: ContextMod;
let di: DiMod;
let forkTypes: ForkTypesMod;
let fsMod: FsMod;
let fsAccess: FsAccessMod;
let fsContract: FsContractMod;
let fsSetups: FsSetupsMod;
let fsNodeMod: FsNodeMod;
let fsNodeSetups: FsNodeSetupsMod;
let gatewayMod: GatewayMod;
let gatewayAccess: GatewayAccessMod;
let gatewayWeb: GatewayWebMod;
let httpAccessControl: HttpAccessControlMod;
let httpSessionMod: HttpSessionMod;
let identityMod: IdentityMod;
let imageStorageMod: ImageStorageMod;
let linkedTreeMod: LinkedTreeMod;
let llmMod: LlmMod;
let llmAccess: LlmAccessMod;
let modelProviderMod: ModelProviderMod;
let modelSelectionMod: ModelSelectionMod;
let rpcMod: RpcMod;
let sessionAccess: SessionAccessMod;
let sessionManagerMod: SessionManagerMod;
let sessionManagerSetups: SessionManagerSetupsMod;
let sessionsContract: SessionsContractMod;
let digestMod: DigestMod;
let digestSetups: DigestSetupsMod;
let digestTypes: DigestTypesMod;
let shareMod: ShareMod;
let shareContract: ShareContractMod;
let shareHttp: ShareHttpMod;
let shareSetups: ShareSetupsMod;
let sidechatTypes: SidechatTypesMod;
let sqliteMod: SqliteMod;
let stateSyncMod: StateSyncMod;
let streamMod: StreamMod;
let subagentTypes: SubagentTypesMod;
let transportMod: TransportMod;
let variantsMod: VariantsMod;
let workspaceCatalogMod: WorkspaceCatalogMod;
let workspaceAccess: WorkspaceAccessMod;
let workspaceFsSetups: WorkspaceFsSetupsMod;
let workspaceSyncContract: WorkspaceSyncContractMod;

const cleanups: Array<() => Promise<void> | void> = [];

const resolveWorkspaceFile = (rel: string) =>
  fileURLToPath(new URL(`../../${rel}`, import.meta.url));

beforeAll(async () => {
  modules = await createHarnessModules({
    aliases: [
      {
        find: /^reactivity$/,
        replacement: resolveWorkspaceFile("apps/web/src/reactivity.ts"),
      },
    ],
  });
  [
    reactivity,
    webGateway,
    accessMod,
    accessContract,
    accessSetups,
    accessTokenMod,
    agentLoopMod,
    agentPresetMod,
    chatControlMod,
    chatControlContract,
    chatControlSetups,
    chatQueueMod,
    chatQueueContract,
    chatQueueSetups,
    contextMod,
    di,
    forkTypes,
    fsMod,
    fsAccess,
    fsContract,
    fsSetups,
    fsNodeMod,
    fsNodeSetups,
    gatewayMod,
    gatewayAccess,
    gatewayWeb,
    httpAccessControl,
    httpSessionMod,
    identityMod,
    imageStorageMod,
    linkedTreeMod,
    llmMod,
    llmAccess,
    modelProviderMod,
    modelSelectionMod,
    rpcMod,
    sessionAccess,
    sessionManagerMod,
    sessionManagerSetups,
    sessionsContract,
    digestMod,
    digestSetups,
    digestTypes,
    shareMod,
    shareContract,
    shareHttp,
    shareSetups,
    sidechatTypes,
    sqliteMod,
    stateSyncMod,
    streamMod,
    subagentTypes,
    transportMod,
    variantsMod,
    workspaceCatalogMod,
    workspaceAccess,
    workspaceFsSetups,
    workspaceSyncContract,
  ] = await Promise.all([
    modules.load<ReactivityMod>("reactivity"),
    modules.load<WebGatewayMod>("/apps/web/src/server/gateway.ts"),
    modules.load<AccessMod>("/packages/access/src/index.ts"),
    modules.load<AccessContractMod>("/packages/access/src/contract.ts"),
    modules.load<AccessSetupsMod>("/packages/access/src/setups.ts"),
    modules.load<AccessTokenMod>("/packages/access-token/src/index.ts"),
    modules.load<AgentLoopMod>("/packages/agent-loop/src/index.ts"),
    modules.load<AgentPresetMod>("/packages/agent-preset/src/index.ts"),
    modules.load<ChatControlMod>("/packages/chat-control/src/index.ts"),
    modules.load<ChatControlContractMod>("/packages/chat-control/src/contract.ts"),
    modules.load<ChatControlSetupsMod>("/packages/chat-control/src/setups.ts"),
    modules.load<ChatQueueMod>("/packages/chat-queue/src/index.ts"),
    modules.load<ChatQueueContractMod>("/packages/chat-queue/src/contract.ts"),
    modules.load<ChatQueueSetupsMod>("/packages/chat-queue/src/setups.ts"),
    modules.load<ContextMod>("/packages/context/src/index.ts"),
    modules.load<DiMod>("/packages/di/src/index.ts"),
    modules.load<ForkTypesMod>("/packages/session-fork/src/types.ts"),
    modules.load<FsMod>("/packages/fs/src/index.ts"),
    modules.load<FsAccessMod>("/packages/fs/src/access.ts"),
    modules.load<FsContractMod>("/packages/fs/src/contract.ts"),
    modules.load<FsSetupsMod>("/packages/fs/src/setups.ts"),
    modules.load<FsNodeMod>("/packages/fs-node/src/index.ts"),
    modules.load<FsNodeSetupsMod>("/packages/fs-node/src/setups.ts"),
    modules.load<GatewayMod>("/packages/gateway/src/index.ts"),
    modules.load<GatewayAccessMod>("/packages/gateway/src/access.ts"),
    modules.load<GatewayWebMod>("/packages/gateway/src/web.ts"),
    modules.load<HttpAccessControlMod>("/packages/http-access-control/src/index.ts"),
    modules.load<HttpSessionMod>("/packages/http-session/src/index.ts"),
    modules.load<IdentityMod>("/packages/harness-identity/src/index.ts"),
    modules.load<ImageStorageMod>("/packages/image-storage/src/index.ts"),
    modules.load<LinkedTreeMod>("/packages/linked-tree/src/index.ts"),
    modules.load<LlmMod>("/packages/llm/src/index.ts"),
    modules.load<LlmAccessMod>("/packages/llm/src/access.ts"),
    modules.load<ModelProviderMod>("/packages/model-provider/src/index.ts"),
    modules.load<ModelSelectionMod>("/packages/model-selection/src/index.ts"),
    modules.load<RpcMod>("/packages/rpc/src/index.ts"),
    modules.load<SessionAccessMod>("/packages/session-manager/src/access.ts"),
    modules.load<SessionManagerMod>("/packages/session-manager/src/index.ts"),
    modules.load<SessionManagerSetupsMod>("/packages/session-manager/src/setups.ts"),
    modules.load<SessionsContractMod>("/packages/session-manager/src/contract.ts"),
    modules.load<DigestMod>("/packages/session-digest/src/index.ts"),
    modules.load<DigestSetupsMod>("/packages/session-digest/src/setups.ts"),
    modules.load<DigestTypesMod>("/packages/session-digest/src/types.ts"),
    modules.load<ShareMod>("/packages/share/src/index.ts"),
    modules.load<ShareContractMod>("/packages/share/src/contract.ts"),
    modules.load<ShareHttpMod>("/packages/share/src/http.ts"),
    modules.load<ShareSetupsMod>("/packages/share/src/setups.ts"),
    modules.load<SidechatTypesMod>("/packages/sidechat/src/types.ts"),
    modules.load<SqliteMod>("/packages/sqlite/src/index.ts"),
    modules.load<StateSyncMod>("/packages/state-sync/src/index.ts"),
    modules.load<StreamMod>("/packages/stream/src/index.ts"),
    modules.load<SubagentTypesMod>("/packages/subagent/src/types.ts"),
    modules.load<TransportMod>("/packages/transport/src/index.ts"),
    modules.load<VariantsMod>("/packages/variants/src/index.ts"),
    modules.load<WorkspaceCatalogMod>("/packages/workspace-catalog/src/index.ts"),
    modules.load<WorkspaceAccessMod>("/packages/workspace-catalog/src/access.ts"),
    modules.load<WorkspaceFsSetupsMod>("/packages/workspace-fs/src/setups.ts"),
    modules.load<WorkspaceSyncContractMod>("/packages/workspace-fs/src/contract.ts"),
  ]);
  void shareSetups;
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await modules?.close();
});

function extractCookiePair(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy();
  return setCookieHeader!.split(";")[0]!.trim();
}

const sid = (id: string) => id as SessionId;
const wid = (id: string) => id as WorkspaceId;
const shid = (id: string) => id as ShareId;
const mid = (id: string) => id as never;

async function httpTransportCall(
  origin: string,
  options: {
    readonly shareQuery?: string;
    readonly cookie?: string;
    readonly bearer?: string;
    readonly harnessId?: string;
    readonly scope?: readonly string[];
    readonly route: string;
    readonly input?: unknown;
  },
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const query =
    options.shareQuery !== undefined ? `?share=${encodeURIComponent(options.shareQuery)}` : "";
  const meta = encodeURIComponent(
    JSON.stringify({
      harnessId: options.harnessId,
      scope: options.scope ?? [],
      route: options.route,
      input:
        options.input !== undefined
          ? JSON.stringify(variantsMod.serializeValue(options.input))
          : undefined,
    }),
  );
  const headers: Record<string, string> = {
    origin,
    "sec-fetch-site": "same-origin",
    "x-harness-meta": meta,
    "content-type": "application/json",
  };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.bearer) headers.authorization = `Bearer ${options.bearer}`;
  const res = await fetch(`${origin}/api/transport/call${query}`, {
    method: "POST",
    headers,
    body: "",
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

describe("Headless @harness/share, @harness/http-session scoped sessions, Gateway share contracts, and HTTP/WS isolation", () => {
  it("persists shares & scoped http_sessions across restarts, preserves share sessions on Owner password rotation, wipes http_sessions on share revoke, enforces grant invariants, and sets RFC 6265bis __Host- cookies on HTTPS", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "harness-share-db-"));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));
    const dbPath = join(tempDir, "shares.sqlite");
    const s1 = sid("sess-persist-1");
    const s2 = sid("sess-persist-2");
    const httpsOrigin = new URL("https://harness.example.com");
    const httpsOriginHash = createHash("sha256")
      .update(httpsOrigin.origin)
      .digest("hex")
      .slice(0, 16);

    const sessionReadGrant = (sessionId: SessionId, expiresAt?: number) =>
      accessMod.AccessGrant.create({
        path: [
          gatewayAccess.HarnessAccessResource.create({ harnessId: "h-local" }),
          sessionAccess.SessionAccessResource.create({ sessionId }),
        ],
        capabilities: [sessionAccess.SessionReadCapability.create()],
        ...(expiresAt !== undefined
          ? { constraints: [accessMod.ExpiresAtAccessConstraint.create({ expiresAt })] }
          : {}),
      });

    let share1Id!: ShareId;
    let share1Secret = "";
    let share1SessionId = "";
    let share1SurfaceId = "";
    let share2Id!: ShareId;
    let share2SessionId = "";
    let ttlSessionId = "";
    let ownerSessionId = "";

    const scope1 = di.Scope.createRoot({ id: "share-persist-1" });
    try {
      const credential = reactivity.shallowRef("owner-password-v1");
      scope1.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        di.createDescriptor(httpSessionMod.HttpSessionService, { credential }),
        shareMod.ShareService,
      ]);
      await scope1.ready();
      const sessions = scope1.get(httpSessionMod.HttpSessionService);
      await sessions.initialize();
      const shares = scope1.get(shareMod.ShareService);

      scope1.setup(() => {
        shareHttp.createShareHttpProvider(shares, sessions);
      });

      // Reject empty grants, AllAccessCapabilities, fallback capabilities, and expired grants
      expect(() => shares.create({ grants: [] })).toThrow(/at least one grant/);
      expect(() =>
        shares.create({
          grants: [
            accessMod.AccessGrant.create({
              path: [],
              capabilities: [accessMod.AllAccessCapabilities.create()],
            }),
          ],
        }),
      ).toThrow(/Forbidden: Shares cannot grant AllAccessCapabilities/);
      expect(() =>
        shares.create({
          grants: [sessionReadGrant(s1, Date.now() - 1_000)],
        }),
      ).toThrow(/at least one active grant/);

      const created1 = shares.create({
        label: "Private client note",
        grants: [sessionReadGrant(s1)],
      });
      const created2 = shares.create({
        label: "Second share",
        grants: [sessionReadGrant(s2)],
      });
      expect(created1.share.id).toMatch(/^[A-Za-z0-9]{16}$/);
      expect(created1.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      share1Id = created1.share.id;
      share1Secret = created1.secret;
      share2Id = created2.share.id;

      expect(() =>
        shares.update({
          id: share1Id,
          grants: [
            accessMod.AccessGrant.create({
              path: [],
              capabilities: [accessMod.AllAccessCapabilities.create()],
            }),
          ],
        }),
      ).toThrow(/Forbidden: Shares cannot grant AllAccessCapabilities/);

      // Verify secret constant-time comparison, reactive Ref<AccessAuthority | null>, and ShareAccessPrincipal minimal payload
      expect(shares.verify(share1Id, `${share1Secret.slice(0, -1)}X`)).toBeNull();
      const verifiedRef = shares.verify(share1Id, share1Secret);
      expect(verifiedRef).not.toBeNull();
      expect(reactivity.isRef(verifiedRef)).toBe(true);
      expect(shares.authority(share1Id)).toBe(verifiedRef);
      const verifiedAuth = verifiedRef!.value!;
      expect(verifiedAuth.principal).toBeInstanceOf(shareMod.ShareAccessPrincipal);
      expect(
        (verifiedAuth.principal as InstanceType<typeof shareMod.ShareAccessPrincipal>).shareId,
      ).toBe(share1Id);
      expect("label" in (verifiedAuth.principal as object)).toBe(false);
      expect("displayName" in (verifiedAuth.principal as object)).toBe(false);

      // Reactive ShareService authority ref updates across shares.update() and partial grant expiry timer
      const share2Ref = shares.authority(share2Id)!;
      expect(reactivity.isRef(share2Ref)).toBe(true);
      expect(share2Ref.value?.grants.length).toBe(1);
      shares.update({
        id: share2Id,
        grants: [sessionReadGrant(s2), sessionReadGrant(s1, Date.now() + 120)],
      });
      expect(share2Ref.value?.grants.length).toBe(2);
      await expect.poll(() => share2Ref.value?.grants.length).toBe(1);

      // Verify HTTPS __Host- cookie redemption and HttpSessionService storage
      const provider = shareHttp.createShareHttpProvider(shares, sessions);
      let capturedStatus = 0;
      let capturedCookie = "";
      const fakeReq = (async function* () {
        yield Buffer.from(JSON.stringify({ shareId: share1Id, secret: share1Secret }));
      })() as unknown as IncomingMessage;
      fakeReq.url = "/api/auth/share";
      fakeReq.method = "POST";
      fakeReq.headers = { host: "harness.example.com", origin: httpsOrigin.origin };
      const fakeRes = {
        setHeader(name: string, value: string) {
          if (name.toLowerCase() === "set-cookie") capturedCookie = value;
        },
        writeHead(code: number) {
          capturedStatus = code;
          return this;
        },
        end() {
          if (!capturedStatus) capturedStatus = 200;
        },
      };
      expect(await provider.handleRequest!(fakeReq, fakeRes as never, httpsOrigin)).toBe(true);
      expect(capturedStatus).toBe(200);
      expect(capturedCookie).toContain(`__Host-harness_share_${httpsOriginHash}_${share1Id}=`);
      expect(capturedCookie).toContain("Path=/");
      expect(capturedCookie).toContain("HttpOnly");
      expect(capturedCookie).toContain("SameSite=Lax");
      expect(capturedCookie).toContain("Secure");
      expect(capturedCookie).not.toMatch(/Domain=/i);

      const cookiePair = extractCookiePair(capturedCookie);
      share1SessionId = cookiePair.slice(cookiePair.indexOf("=") + 1);

      const ownerSession = await sessions.create(httpsOrigin.origin);
      ownerSessionId = ownerSession.id;
      const share2Session = await sessions.create(httpsOrigin.origin, `share:${share2Id}`);
      share2SessionId = share2Session.id;
      ttlSessionId = (await sessions.create(httpsOrigin.origin, "share:ttl-test")).id;

      // Scope & origin isolation inside HttpSessionService.verify
      expect(await sessions.verify(share1SessionId, httpsOrigin.origin)).toBeNull();
      expect(
        await sessions.verify(ownerSessionId, httpsOrigin.origin, `share:${share1Id}`),
      ).toBeNull();
      expect(
        await sessions.verify(share1SessionId, "https://evil.example.com", `share:${share1Id}`),
      ).toBeNull();
      const verifiedOwner = await sessions.verify(ownerSessionId, httpsOrigin.origin);
      const verifiedShare1 = await sessions.verify(
        share1SessionId,
        httpsOrigin.origin,
        `share:${share1Id}`,
      );
      const verifiedShare2 = await sessions.verify(
        share2SessionId,
        httpsOrigin.origin,
        `share:${share2Id}`,
      );
      expect(verifiedOwner).not.toBeNull();
      expect(verifiedShare1).not.toBeNull();
      expect(verifiedShare2).not.toBeNull();
      expect(verifiedOwner!.surfaceId).toMatch(/^[0-9a-f-]{36}$/);
      expect(verifiedShare1!.surfaceId).toMatch(/^[0-9a-f-]{36}$/);
      expect(verifiedShare2!.surfaceId).toMatch(/^[0-9a-f-]{36}$/);
      share1SurfaceId = verifiedShare1!.surfaceId;
      expect(reactivity.isRef(verifiedOwner!.active)).toBe(true);
      expect(reactivity.isRef(verifiedShare1!.active)).toBe(true);
      expect(reactivity.isRef(verifiedShare2!.active)).toBe(true);
      const ownerActive = reactivity.computed(() => verifiedOwner!.active.value);
      const share1Active = reactivity.computed(() => verifiedShare1!.active.value);
      const share2Active = reactivity.computed(() => verifiedShare2!.active.value);
      expect(ownerActive.value).toBe(true);
      expect(share1Active.value).toBe(true);
      expect(share2Active.value).toBe(true);

      // Runtime Owner password rotation IMMEDIATELY sets verifiedOwner.active.value = false BEFORE calling sessions.verify()!
      credential.value = "owner-password-v2";
      expect(verifiedOwner!.active.value).toBe(false);
      expect(ownerActive.value).toBe(false);
      expect(share1Active.value).toBe(true);
      expect(share2Active.value).toBe(true);
      expect(await sessions.verify(ownerSessionId, httpsOrigin.origin)).toBeNull();
      expect(
        await sessions.verify(share1SessionId, httpsOrigin.origin, `share:${share1Id}`),
      ).not.toBeNull();
      expect(
        await sessions.verify(share2SessionId, httpsOrigin.origin, `share:${share2Id}`),
      ).not.toBeNull();

      // Re-issue an Owner session under v2, then revoke share2 -> wipes share2's http_sessions & nulls share2Ref while leaving Owner & share1 intact
      ownerSessionId = (await sessions.create(httpsOrigin.origin)).id;
      const verifiedOwnerV2 = (await sessions.verify(ownerSessionId, httpsOrigin.origin))!;
      expect(verifiedOwnerV2.active.value).toBe(true);
      expect(
        shares.revokeWhere((r) =>
          r.equals(sessionAccess.SessionAccessResource.create({ sessionId: s2 })),
        ),
      ).toBe(1);
      expect(share2Ref.value).toBeNull();
      expect(share2Active.value).toBe(false);
      expect(verifiedOwnerV2.active.value).toBe(true);
      expect(share1Active.value).toBe(true);
      expect(
        await sessions.verify(share2SessionId, httpsOrigin.origin, `share:${share2Id}`),
      ).toBeNull();
      const sqlite = scope1.get(sqliteMod.SqliteService);
      const remainingScopes = await sqlite.read<{ scope: string }>(
        "SELECT scope FROM http_sessions ORDER BY scope ASC",
      );
      expect(remainingScopes.map((r) => r.scope)).toEqual(
        ["", `share:${share1Id}`, "share:ttl-test"].sort(),
      );

      await sqlite.close();
    } finally {
      scope1.dispose();
    }

    // Restart with a NEW Owner password (v3): Owner session from v2 is wiped on restore(), while share1 & its http_session survive!
    const scope2 = di.Scope.createRoot({ id: "share-persist-2" });
    try {
      const credential = reactivity.shallowRef("owner-password-v3");
      scope2.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        di.createDescriptor(httpSessionMod.HttpSessionService, { credential }),
        shareMod.ShareService,
      ]);
      await scope2.ready();
      const sqlite2 = scope2.get(sqliteMod.SqliteService);
      sqlite2.write(
        "UPDATE http_sessions SET expires_at = ? WHERE scope = ?",
        Date.now() + 400,
        "share:ttl-test",
      );
      const sessions = scope2.get(httpSessionMod.HttpSessionService);
      await sessions.initialize();
      const reloaded = scope2.get(shareMod.ShareService);

      const ttlVerified = await sessions.verify(ttlSessionId, httpsOrigin.origin, "share:ttl-test");
      expect(ttlVerified).not.toBeNull();
      expect(ttlVerified!.active.value).toBe(true);
      // Proactive TTL expiry timer flips active.value to false and deletes from SQLite without calling sessions.verify()!
      await expect.poll(() => ttlVerified!.active.value).toBe(false);
      expect(
        await sqlite2.read<{ scope: string }>(
          "SELECT scope FROM http_sessions WHERE scope = ?",
          "share:ttl-test",
        ),
      ).toEqual([]);

      expect(reloaded.shares.get(share1Id)?.label).toBe("Private client note");
      expect(reloaded.shares.has(share2Id)).toBe(false);
      expect(await sessions.verify(ownerSessionId, httpsOrigin.origin)).toBeNull();
      const restoredShareSession = await sessions.verify(
        share1SessionId,
        httpsOrigin.origin,
        `share:${share1Id}`,
      );
      expect(restoredShareSession).not.toBeNull();
      expect(restoredShareSession!.surfaceId).toBe(share1SurfaceId);
      const restoredShareActive = reactivity.computed(() => restoredShareSession!.active.value);
      expect(restoredShareActive.value).toBe(true);
      const restoredAuthRef = reloaded.authority(share1Id);
      expect(reactivity.isRef(restoredAuthRef)).toBe(true);
      expect(restoredAuthRef?.value?.principal).toBeInstanceOf(shareMod.ShareAccessPrincipal);
      sessions.revokeScope(`share:${share1Id}`);
      expect(restoredShareSession!.active.value).toBe(false);
      expect(restoredShareActive.value).toBe(false);
      expect(
        await sessions.verify(share1SessionId, httpsOrigin.origin, `share:${share1Id}`),
      ).toBeNull();
      expect(reloaded.revoke(share1Id)).toBe(true);
      expect(restoredAuthRef?.value).toBeNull();

      await sqlite2.close();
    } finally {
      scope2.dispose();
    }
  });

  it("enforces ShareStateSyncContract & ShareRpcContract default-deny guards and policy.covers attenuation for scoped htk_ issuers", async () => {
    const gatewayScope = di.Scope.createRoot({ id: "share-attenuation-gateway" });
    cleanups.push(() => gatewayScope.dispose());
    const localScope = di.Scope.createRoot({ id: "share-attenuation-local" });
    cleanups.push(() => localScope.dispose());

    localScope.provideAll([[transportMod.ServerTransport, transportMod.RootServerTransport]]);
    await localScope.ready();

    const origins = reactivity.shallowRef<readonly string[]>([]);
    gatewayScope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      di.createDescriptor(accessTokenMod.AccessTokenService, "owner-root-secret"),
      di.createDescriptor(
        httpAccessControl.HttpAccessControlService,
        httpAccessControl.resolveHttpAccessOptions({ origins, password: "owner-password" }),
      ),
    ]);
    const access = gatewayScope.get(httpAccessControl.HttpAccessControlService);
    await Promise.all([access.initialize(), gatewayScope.ready()]);

    const registry = gatewayMod.createHarnessRegistry();
    registry.register({
      meta: { harnessId: "h-local", name: "Local", kind: "local" },
      resolveRuntime: async () => localScope.get(transportMod.ServerTransport),
    });
    registry.setDefault("h-local");

    const router = webGateway.createWebGatewayRouter(gatewayScope, registry);
    cleanups.push(() => router.dispose());
    await gatewayScope.ready();

    const internalServer = createHttpServer();
    gatewayWeb.attachHttpGateway(internalServer, router, { authenticators: [access] });
    cleanups.push(() => {
      internalServer.emit("close");
    });

    const httpServer = createHttpServer((req, res) => {
      void (async () => {
        if (await access.handleRequest(req, res)) return;
        internalServer.emit("request", req, res);
      })();
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          if (!httpServer.listening) return resolve();
          httpServer.close(() => resolve());
        }),
    );
    const port = (httpServer.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    origins.value = [origin];

    const tokens = gatewayScope.get(accessTokenMod.AccessTokenService);
    const s1 = sid("sess-attenuate-1");
    const hRes = gatewayAccess.HarnessAccessResource.create({ harnessId: "h-local" });
    const sRes = sessionAccess.SessionAccessResource.create({ sessionId: s1 });

    const unboundedReadGrant = accessMod.AccessGrant.create({
      path: [hRes, sRes],
      capabilities: [sessionAccess.SessionReadCapability.create()],
    });
    const boundedAdminExpiry = Date.now() + 60_000;
    const tighterShareExpiry = boundedAdminExpiry - 10_000;
    const looserShareExpiry = boundedAdminExpiry + 10_000;

    const tighterReadGrant = accessMod.AccessGrant.create({
      path: [hRes, sRes],
      capabilities: [sessionAccess.SessionReadCapability.create()],
      constraints: [accessMod.ExpiresAtAccessConstraint.create({ expiresAt: tighterShareExpiry })],
    });
    const looserReadGrant = accessMod.AccessGrant.create({
      path: [hRes, sRes],
      capabilities: [sessionAccess.SessionReadCapability.create()],
      constraints: [accessMod.ExpiresAtAccessConstraint.create({ expiresAt: looserShareExpiry })],
    });

    // Scoped htk_ without AllAccessCapabilities cannot access ShareRpcContract
    const readerToken = tokens.create({
      name: "Session Reader",
      grants: [unboundedReadGrant],
    });
    expect(
      (
        await httpTransportCall(origin, {
          bearer: readerToken.token,
          route: shareContract.ShareRpcContract.endpoints.create.route,
          input: { grants: [unboundedReadGrant] },
        })
      ).status,
    ).toBe(403);

    // Forged ShareAccessPrincipal with AllAccessCapabilities is also rejected by canManageShares
    const forgedSharePeer: GatewayPeer = {
      surfaceId: "forged-share",
      authority: accessMod.AccessAuthority.create({
        principal: shareMod.ShareAccessPrincipal.create({
          shareId: shid("AbCdEfGhIjKlMnOp"),
        }),
        grants: [
          accessMod.AccessGrant.create({
            path: [],
            capabilities: [accessMod.AllAccessCapabilities.create()],
          }),
        ],
      }),
    };
    await expect(
      router
        .clientForPeer(forgedSharePeer)
        .call(shareContract.ShareRpcContract.endpoints.create.route, {
          input: JSON.stringify(variantsMod.serializeValue({ grants: [unboundedReadGrant] })),
        }),
    ).rejects.toThrow(/Forbidden:/);

    // Owner creates an unbounded share
    const ownerShare = gatewayScope.get(shareMod.ShareService).create({
      label: "Owner Unbounded Share",
      grants: [unboundedReadGrant],
    });

    // Bounded htk_ Gateway Admin (AllAccessCapabilities bounded by boundedAdminExpiry)
    const boundedAdminToken = tokens.create({
      name: "Bounded Admin",
      grants: [
        accessMod.AccessGrant.create({
          path: [],
          capabilities: [accessMod.AllAccessCapabilities.create()],
          constraints: [
            accessMod.ExpiresAtAccessConstraint.create({ expiresAt: boundedAdminExpiry }),
          ],
        }),
      ],
    });

    // Bounded admin CANNOT create unbounded or looser-expiry shares (403)
    expect(
      (
        await httpTransportCall(origin, {
          bearer: boundedAdminToken.token,
          route: shareContract.ShareRpcContract.endpoints.create.route,
          input: { grants: [unboundedReadGrant] },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await httpTransportCall(origin, {
          bearer: boundedAdminToken.token,
          route: shareContract.ShareRpcContract.endpoints.create.route,
          input: { grants: [looserReadGrant] },
        })
      ).status,
    ).toBe(403);

    // Bounded admin CAN create a share with tighter expiry
    const boundedCreateRes = await httpTransportCall(origin, {
      bearer: boundedAdminToken.token,
      route: shareContract.ShareRpcContract.endpoints.create.route,
      input: { label: "Tighter Share", grants: [tighterReadGrant] },
    });
    expect(boundedCreateRes.status).toBe(200);
    const tighterCreated = shareContract.CreatedShareSchema.parse(
      variantsMod.deserializeValue(JSON.parse(String(boundedCreateRes.json.result))),
    );

    // Bounded admin CANNOT update or revoke Owner's unbounded share, nor widen tighter share to unbounded
    expect(
      (
        await httpTransportCall(origin, {
          bearer: boundedAdminToken.token,
          route: shareContract.ShareRpcContract.endpoints.update.route,
          input: { id: ownerShare.share.id, label: "Hijack" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await httpTransportCall(origin, {
          bearer: boundedAdminToken.token,
          route: shareContract.ShareRpcContract.endpoints.update.route,
          input: { id: tighterCreated.share.id, grants: [unboundedReadGrant] },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await httpTransportCall(origin, {
          bearer: boundedAdminToken.token,
          route: shareContract.ShareRpcContract.endpoints.revoke.route,
          input: { id: ownerShare.share.id },
        })
      ).status,
    ).toBe(403);

    // ShareStateSyncContract filters items by policy.covers(authority, item.grants)
    class DirectClientAdapter extends transportMod.TransportClient {
      private readonly inner: TransportClientType;
      constructor(inner: TransportClientType) {
        super();
        this.inner = inner;
      }
      override call(route: string, opts?: TransportCallOptions): Promise<TransportPayload | void> {
        return this.inner.call(route, opts);
      }
      override stream(
        route: string,
        opts?: TransportCallOptions,
      ): AsyncIterable<string | Uint8Array> {
        return this.inner.stream(route, opts);
      }
    }

    const boundedPeer: GatewayPeer = {
      surfaceId: "bounded-admin",
      authority: tokens.verify(boundedAdminToken.token)!,
    };
    const boundedClientScope = di.Scope.createRoot({ id: "bounded-share-client" });
    cleanups.push(() => boundedClientScope.dispose());
    boundedClientScope.provideAll([
      [
        transportMod.TransportClient,
        di.createDescriptor(DirectClientAdapter, router.clientForPeer(boundedPeer)),
      ],
      rpcMod.RpcClientService,
      stateSyncMod.StateSyncClientService,
    ]);
    await boundedClientScope.ready();

    let boundedSynced!: ReadonlySyncedArrayClient<ShareRecord>;
    let boundedRpc!: RpcClient<typeof ShareRpcContractType>;
    boundedClientScope.setup(() => {
      boundedSynced = di
        .inject(stateSyncMod.StateSyncClientService)
        .use(shareContract.ShareStateSyncContract).items;
      boundedRpc = di.inject(rpcMod.RpcClientService).use(shareContract.ShareRpcContract);
    });

    await expect.poll(() => boundedSynced.synced).toBe(true);
    expect(boundedSynced.items.map((item) => item.id)).toEqual([tighterCreated.share.id]);

    const updated = await boundedRpc.update({
      id: tighterCreated.share.id,
      label: "Renamed Tighter Share",
    });
    expect(updated?.label).toBe("Renamed Tighter Share");
    expect(await boundedRpc.revoke({ id: tighterCreated.share.id })).toBe(true);
    await expect.poll(() => boundedSynced.items.length).toBe(0);
  });

  it("enforces zero-bundle /s/<shareId> CSP HTML bootstrap, POST /api/auth/share & logout, multi-tab isolation alongside Owner cookie, Subagent vs Fork/Sidechat/sibling visibility, workspace/FsAccessResource containment, live viewer<->collaborator updates, mid-stream expiry, target cleanup, and 4403 WS close", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);

    const rawTemp = await mkdtemp(join(tmpdir(), "harness-share-ws-"));
    cleanups.push(() => rm(rawTemp, { recursive: true, force: true }));
    const wsRootPath = await realpath(rawTemp);
    const w1Dir = join(wsRootPath, "ws1");
    const w2Dir = join(wsRootPath, "ws2");
    await mkdir(join(w1Dir, "subdir-a"), { recursive: true });
    await mkdir(join(w1Dir, "subdir-b"), { recursive: true });
    await mkdir(w2Dir, { recursive: true });
    await writeFile(join(w1Dir, "subdir-a", "allowed.txt"), "hello-from-subdir-a", "utf8");
    await writeFile(join(w1Dir, "subdir-b", "secret.txt"), "top-secret-subdir-b", "utf8");
    await writeFile(join(w2Dir, "other.txt"), "other-workspace", "utf8");

    const origins = reactivity.shallowRef<readonly string[]>(["http://127.0.0.1"]);
    const gatewayScope = di.Scope.createRoot({ id: "test-gateway" });
    cleanups.push(() => gatewayScope.dispose());
    gatewayScope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      di.createDescriptor(accessTokenMod.AccessTokenService, "owner-root-token"),
      di.createDescriptor(
        httpAccessControl.HttpAccessControlService,
        httpAccessControl.resolveHttpAccessOptions({
          origins,
          password: "owner-password",
          loginHtml: "<!doctype html><html><body>OWNER_LOGIN_HTML</body></html>",
        }),
      ),
    ]);
    const access = gatewayScope.get(httpAccessControl.HttpAccessControlService);
    await Promise.all([access.initialize(), gatewayScope.ready()]);

    const harnessScope = di.Scope.createRoot({ id: "test-local-harness" });
    cleanups.push(() => harnessScope.dispose());
    harnessScope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      [transportMod.ServerTransport, transportMod.RootServerTransport],
      rpcMod.RpcServerService,
      streamMod.StreamServerService,
      stateSyncMod.StateSyncServerService,
      accessMod.AccessPolicyService,
      identityMod.HarnessIdentityService,
      fsNodeMod.NodeFsService,
      fsMod.FsService,
      workspaceCatalogMod.WorkspaceCatalog,
      digestMod.SessionDigestStore,
      linkedTreeMod.LinkedTree,
      agentPresetMod.AgentPresetRegistry,
      modelProviderMod.ModelProviderManager,
      modelSelectionMod.ModelSelectionService,
      di.createDescriptor(imageStorageMod.ImageStorageService, join(wsRootPath, "images")),
      sessionManagerMod.SessionManager,
    ]);
    await harnessScope.ready();

    harnessScope.setup(() => {
      accessSetups.useTransportAccessMiddleware();
      accessSetups.useAccessStateSyncHandlers();
      digestSetups.useSessionAccessHooks();
      sessionManagerSetups.useSessionTransportSetupHook();
      sessionManagerSetups.useSessionsStateSyncHandlers();
      fsNodeSetups.useLocalOsFsProvider();
      workspaceFsSetups.useWorkspaceAccessHooks();
      workspaceFsSetups.useWorkspaceStateSyncHandlers();
      fsSetups.useFsHandlers();
      harnessScope.get(sessionManagerMod.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([
          di.createDescriptor(
            accessMod.AccessScope,
            sessionAccess.SessionAccessResource.create({ sessionId: id }),
          ),
          di.createDescriptor(digestMod.SessionDigestService, { id }),
          contextMod.Context,
          modelInputModule.ModelInput, agentLoopMod.AgentLoop,
          chatControlMod.ChatControlService,
          chatQueueMod.ChatQueueService,
        ]);
        accessSetups.useTransportAccessMiddleware();
        chatControlSetups.useChatControlRpcHandlers();
        chatQueueSetups.useChatQueueRpcHandlers();
        next();
      });
    });
    await harnessScope.ready();

    const localHarnessId = harnessScope.get(identityMod.HarnessIdentityService).id;
    const registry = gatewayMod.createHarnessRegistry();
    registry.register({
      meta: { harnessId: localHarnessId, name: "Local", kind: "local" },
      resolveRuntime: async () =>
        harnessScope.get(transportMod.ServerTransport) as InstanceType<
          typeof transportMod.RootServerTransport
        >,
    });
    registry.setDefault(localHarnessId);

    const router = webGateway.createWebGatewayRouter(gatewayScope, registry);
    cleanups.push(() => router.dispose());
    await gatewayScope.ready();
    const shares = gatewayScope.get(shareMod.ShareService);

    // Wire target-removal cleanup on local harnessScope (same contract as apps/web/server.ts & prod.ts)
    const sessionManager = harnessScope.get(sessionManagerMod.SessionManager);
    const catalog = harnessScope.get(workspaceCatalogMod.WorkspaceCatalog);
    harnessScope.setup(() => {
      sessionManager.hooks.remove.use((id, next) => {
        shares.revokeWhere((r) =>
          r.equals(sessionAccess.SessionAccessResource.create({ sessionId: id })),
        );
        next();
      });
      let previousIds = new Set(catalog.items.map((item) => item.id));
      reactivity.onScopeDispose(
        catalog.host.subscribe(() => {
          const currentIds = new Set(catalog.items.map((item) => item.id));
          for (const id of previousIds) {
            if (!currentIds.has(id)) {
              shares.revokeWhere((r) =>
                r.equals(workspaceAccess.WorkspaceAccessResource.create({ workspaceId: id })),
              );
            }
          }
          previousIds = currentIds;
        }),
      );
    });

    const w1Id = wid("ws-1");
    const w2Id = wid("ws-2");
    const w1Root = fsMod.OsFsPath.create({ harnessId: localHarnessId, path: w1Dir });
    const w2Root = fsMod.OsFsPath.create({ harnessId: localHarnessId, path: w2Dir });
    catalog.host.items.push(
      { id: w1Id, name: "Workspace One", executors: [{ folders: [w1Root] }] },
      { id: w2Id, name: "Workspace Two", executors: [{ folders: [w2Root] }] },
    );

    const digestStore = harnessScope.get(digestMod.SessionDigestStore);
    const sShared = sid("sess-shared");
    const sSubagent = sid("sess-subagent");
    const sFork = sid("sess-private-fork");
    const sSidechat = sid("sess-private-sidechat");
    const sSibling = sid("sess-private-sibling");

    digestStore.get(sShared).set(digestTypes.sessionWorkspaceIdField, w1Id);
    await sessionManager.create({ id: sShared });

    digestStore
      .get(sSubagent)
      .set(digestTypes.sessionWorkspaceIdField, w1Id)
      .set(
        digestTypes.SessionOriginField,
        subagentTypes.SubagentOrigin.create({ name: "subagent-worker" }),
      );
    await sessionManager.create({ id: sSubagent, parentId: sShared });

    digestStore
      .get(sFork)
      .set(digestTypes.sessionWorkspaceIdField, w1Id)
      .set(digestTypes.SessionOriginField, forkTypes.ForkOrigin.create({ forkIndex: 1 }));
    await sessionManager.create({ id: sFork, parentId: sShared });

    digestStore
      .get(sSidechat)
      .set(digestTypes.sessionWorkspaceIdField, w1Id)
      .set(digestTypes.SessionOriginField, sidechatTypes.SidechatOrigin.create({ forkIndex: 1 }));
    await sessionManager.create({ id: sSidechat, parentId: sShared });

    digestStore.get(sSibling).set(digestTypes.sessionWorkspaceIdField, w1Id);
    await sessionManager.create({ id: sSibling });

    const internalTransportServer = createHttpServer();
    gatewayWeb.attachHttpGateway(internalTransportServer, router, { authenticators: [access] });
    cleanups.push(() => {
      internalTransportServer.emit("close");
    });

    const httpServer = createHttpServer((req, res) => {
      void (async () => {
        if (await access.handleRequest(req, res)) return;
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        if (pathname.startsWith("/api/transport/")) {
          internalTransportServer.emit("request", req, res);
          return;
        }
        if (pathname === "/api" || pathname.startsWith("/api/")) {
          res.writeHead(404).end("Not Found");
          return;
        }
        if (pathname.startsWith("/assets/")) {
          res.writeHead(200, { "content-type": "application/javascript" }).end("/* bundle */");
          return;
        }
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end("<!doctype html><html><body>WORKBENCH_INDEX_HTML</body></html>");
      })();
    });
    httpServer.on("upgrade", (req, socket, head) => {
      void (async () => {
        const peer = await access.authenticate(req);
        if (!peer) {
          socket.end(
            "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            () => socket.destroy(),
          );
          return;
        }
        internalTransportServer.emit("upgrade", req, socket, head);
      })();
    });

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          if (!httpServer.listening) return resolve();
          httpServer.close(() => resolve());
        }),
    );
    const port = (httpServer.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    origins.value = [origin];
    const originHash = createHash("sha256").update(origin).digest("hex").slice(0, 16);

    class PeerTransportAdapter extends transportMod.TransportClient {
      private readonly inner: TransportClientType;
      constructor(inner: TransportClientType) {
        super();
        this.inner = inner;
      }
      override call(
        route: string,
        options?: TransportCallOptions,
      ): Promise<TransportPayload | void> {
        return this.inner.call(route, options);
      }
      override stream(
        route: string,
        options?: TransportCallOptions,
      ): AsyncIterable<string | Uint8Array> {
        return this.inner.stream(route, options);
      }
    }

    const hRes = gatewayAccess.HarnessAccessResource.create({ harnessId: localHarnessId });
    const sharedRes = sessionAccess.SessionAccessResource.create({ sessionId: sShared });
    const subagentRes = sessionAccess.SessionAccessResource.create({ sessionId: sSubagent });
    const w1Res = workspaceAccess.WorkspaceAccessResource.create({ workspaceId: w1Id });
    const w2Res = workspaceAccess.WorkspaceAccessResource.create({ workspaceId: w2Id });

    // Owner signs in on Tab 1 and gets Owner session cookie
    const ownerLoginRes = await fetch(`${origin}/api/auth/login`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ password: "owner-password" }),
    });
    expect(ownerLoginRes.status).toBe(200);
    const ownerCookie = extractCookiePair(ownerLoginRes.headers.get("set-cookie"));
    expect(ownerCookie).toMatch(/^harness_session_[0-9a-f]{16}=/);

    // Headless Owner RPC/StateSync client creates a read-only session viewer share via ShareRpcContract
    const ownerPeer: GatewayPeer = {
      surfaceId: "owner-client",
      authority: accessMod.AccessAuthority.full(accessMod.OwnerAccessPrincipal.create()),
    };
    const ownerClientScope = di.Scope.createRoot({ id: "owner-client" });
    cleanups.push(() => ownerClientScope.dispose());
    ownerClientScope.provideAll([
      [
        transportMod.TransportClient,
        di.createDescriptor(PeerTransportAdapter, router.clientForPeer(ownerPeer)),
      ],
      rpcMod.RpcClientService,
      stateSyncMod.StateSyncClientService,
    ]);
    await ownerClientScope.ready();

    let ownerShareRpc!: RpcClient<typeof ShareRpcContractType>;
    let ownerSharesSync!: ReadonlySyncedArrayClient<ShareRecord>;
    ownerClientScope.setup(() => {
      ownerShareRpc = di.inject(rpcMod.RpcClientService).use(shareContract.ShareRpcContract);
      ownerSharesSync = di
        .inject(stateSyncMod.StateSyncClientService)
        .use(shareContract.ShareStateSyncContract).items;
    });

    const viewerCreated = await ownerShareRpc.create({
      label: "Owner private label",
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, sharedRes],
          capabilities: [sessionAccess.SessionReadCapability.create()],
        }),
      ],
    });
    const shareId = viewerCreated.share.id;
    await expect.poll(() => ownerSharesSync.items.map((s) => s.id)).toEqual([shareId]);

    // --- MULTI-TAB ISOLATION, CROSS-SITE LINK NAVIGATION & ZERO-BUNDLE CSP HTML BOOTSTRAP ---
    // External link click (`Sec-Fetch-Site: cross-site`) on GET /s/<shareId> WITH Owner cookie:
    // MUST serve 200 with @harness/share/http's CSP-locked redemption HTML (not 403 and not OWNER_LOGIN_HTML)!
    const crossSiteShareDoc = await fetch(`${origin}/s/${shareId}`, {
      headers: {
        cookie: ownerCookie,
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    expect(crossSiteShareDoc.status).toBe(200);
    expect(crossSiteShareDoc.headers.get("referrer-policy")).toBe("no-referrer");
    expect(crossSiteShareDoc.headers.get("content-security-policy")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    const crossSiteShareHtml = await crossSiteShareDoc.text();
    expect(crossSiteShareHtml).toContain("/api/auth/share");
    expect(crossSiteShareHtml).toContain("history.replaceState");
    expect(crossSiteShareHtml).not.toContain("WORKBENCH_INDEX_HTML");
    expect(crossSiteShareHtml).not.toContain("OWNER_LOGIN_HTML");

    // External link click (`Sec-Fetch-Site: cross-site`) on GET / serves 200 loginHtml (not 403)
    const crossSiteRootDoc = await fetch(`${origin}/`, {
      headers: {
        cookie: ownerCookie,
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    expect(crossSiteRootDoc.status).toBe(200);
    expect(await crossSiteRootDoc.text()).toContain("OWNER_LOGIN_HTML");

    // Cross-site POST /api/auth/share (`Sec-Fetch-Site: cross-site`) is rejected with 403 Forbidden
    const crossSiteRedeemRes = await fetch(`${origin}/api/auth/share`, {
      method: "POST",
      headers: {
        origin: "https://attacker.example",
        cookie: ownerCookie,
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ shareId, secret: viewerCreated.secret }),
    });
    expect(crossSiteRedeemRes.status).toBe(403);
    expect(await crossSiteRedeemRes.text()).toBe("Forbidden");

    // Also reject cross-site POST /api/auth/share even without an Origin header (`Sec-Fetch-Site: cross-site`)
    const crossSiteNoOriginRedeemRes = await fetch(`${origin}/api/auth/share`, {
      method: "POST",
      headers: {
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ shareId, secret: viewerCreated.secret }),
    });
    expect(crossSiteNoOriginRedeemRes.status).toBe(403);
    expect(await crossSiteNoOriginRedeemRes.text()).toBe("Forbidden");

    // Tab 2 opens /s/<shareId> same-origin WITH Owner cookie BEFORE redeeming:
    // MUST serve @harness/share/http's CSP-locked redemption HTML (neither WORKBENCH_INDEX_HTML nor OWNER_LOGIN_HTML)!
    const unredeemedTab2Doc = await fetch(`${origin}/s/${shareId}`, {
      headers: {
        cookie: ownerCookie,
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    expect(unredeemedTab2Doc.status).toBe(200);
    expect(unredeemedTab2Doc.headers.get("referrer-policy")).toBe("no-referrer");
    expect(unredeemedTab2Doc.headers.get("content-security-policy")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    const unredeemedHtml = await unredeemedTab2Doc.text();
    expect(unredeemedHtml).toContain("/api/auth/share");
    expect(unredeemedHtml).toContain("history.replaceState");
    expect(unredeemedHtml).not.toContain("WORKBENCH_INDEX_HTML");
    expect(unredeemedHtml).not.toContain("OWNER_LOGIN_HTML");

    const unredeemedStatus = await fetch(`${origin}/api/auth/status?share=${shareId}`, {
      headers: { cookie: ownerCookie, "sec-fetch-site": "same-origin" },
    });
    expect(await unredeemedStatus.json()).toEqual({ authRequired: true, authenticated: false });

    const ownerFallbackAttempt = await httpTransportCall(origin, {
      shareQuery: shareId,
      cookie: ownerCookie,
      harnessId: localHarnessId,
      scope: [sShared],
      route: chatQueueContract.ChatQueueRpcContract.endpoints.remove.route,
      input: { itemId: "msg-1" },
    });
    expect(ownerFallbackAttempt.status).toBe(401);

    // Redeem /s/<shareId>#<secret> via POST /api/auth/share
    const redeemRes = await fetch(`${origin}/api/auth/share`, {
      method: "POST",
      headers: { origin, cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({ shareId, secret: viewerCreated.secret }),
    });
    expect(redeemRes.status).toBe(200);
    const rawSetShareCookie = redeemRes.headers.get("set-cookie")!;
    expect(rawSetShareCookie).toContain(`harness_share_${originHash}_${shareId}=`);
    expect(rawSetShareCookie).toContain("Path=/");
    expect(rawSetShareCookie).toContain("HttpOnly");
    expect(rawSetShareCookie).toContain("SameSite=Lax");
    const shareCookie = extractCookiePair(rawSetShareCookie);
    const sameBrowserBothCookies = `${ownerCookie}; ${shareCookie}`;

    // Now GET /s/<shareId> serves index.html, and status?share=<shareId> is authenticated (even with shareCookie alone)
    const redeemedTab2Doc = await fetch(`${origin}/s/${shareId}`, {
      headers: {
        cookie: sameBrowserBothCookies,
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    expect(await redeemedTab2Doc.text()).toContain("WORKBENCH_INDEX_HTML");
    const redeemedStatus = await fetch(`${origin}/api/auth/status?share=${shareId}`, {
      headers: { cookie: shareCookie, "sec-fetch-site": "same-origin" },
    });
    expect(await redeemedStatus.json()).toEqual({ authRequired: true, authenticated: true });

    // Guest with ONLY shareCookie can fetch static JS assets, CANNOT load `/` index.html, and CANNOT call /api/transport/* without ?share=
    const guestAssetRes = await fetch(`${origin}/assets/app.js`, {
      headers: { cookie: shareCookie, "sec-fetch-site": "same-origin" },
    });
    expect(guestAssetRes.status).toBe(200);
    const guestRootDocRes = await fetch(`${origin}/`, {
      headers: {
        cookie: shareCookie,
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    expect(await guestRootDocRes.text()).toContain("OWNER_LOGIN_HTML");
    const guestUnscopedTransport = await httpTransportCall(origin, {
      cookie: shareCookie,
      harnessId: localHarnessId,
      route: fsContract.FsRpcContract.endpoints.read.route,
      input: { path: w1Root.join("subdir-a/allowed.txt") },
    });
    expect(guestUnscopedTransport.status).toBe(401);

    // Same browser sending BOTH Owner cookie AND Share cookie with ?share=<shareId> is strictly restricted to the Share!
    const guestPushDenied = await httpTransportCall(origin, {
      shareQuery: shareId,
      cookie: sameBrowserBothCookies,
      harnessId: localHarnessId,
      scope: [sShared],
      route: chatQueueContract.ChatQueueRpcContract.endpoints.push.route,
      input: {
        target: "queue",
        messages: [
          llmMod.UserMessage.create({
            id: mid("m-denied"),
            content: [llmMod.TextBlock.create({ text: "guest cannot prompt yet" })],
          }),
        ],
      },
    });
    expect(guestPushDenied.status).toBe(403);
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: shareId,
          cookie: sameBrowserBothCookies,
          route: shareContract.ShareRpcContract.endpoints.revoke.route,
          input: { id: shareId },
        })
      ).status,
    ).toBe(403);

    // --- HEADLESS STATE-SYNC STREAM: LINEAGE VISIBILITY & LIVE UPGRADE / DOWNGRADE ---
    const guestPeer = (await access.authenticate({
      url: `/?share=${encodeURIComponent(shareId)}`,
      method: "GET",
      headers: {
        host: new URL(origin).host,
        origin,
        "sec-fetch-site": "same-origin",
        cookie: sameBrowserBothCookies,
      },
    } as IncomingMessage))!;
    expect(guestPeer).not.toBeNull();

    const guestHarnessClientScope = di.Scope.createRoot({ id: "guest-harness-client" });
    cleanups.push(() => guestHarnessClientScope.dispose());
    guestHarnessClientScope.provideAll([
      [
        transportMod.TransportClient,
        di.createDescriptor(PeerTransportAdapter, router.clientForPeer(guestPeer, localHarnessId)),
      ],
      rpcMod.RpcClientService,
      stateSyncMod.StateSyncClientService,
    ]);
    await guestHarnessClientScope.ready();

    const { guestAuthoritySync, guestSessionsSync, guestWorkspacesSync } =
      guestHarnessClientScope.run(() => ({
        guestAuthoritySync: guestHarnessClientScope
          .get(stateSyncMod.StateSyncClientService)
          .use(accessContract.AccessStateSyncContract).authority,
        guestSessionsSync: guestHarnessClientScope
          .get(stateSyncMod.StateSyncClientService)
          .use(sessionsContract.SessionsStateSyncContract).items,
        guestWorkspacesSync: guestHarnessClientScope
          .get(stateSyncMod.StateSyncClientService)
          .use(workspaceSyncContract.WorkspaceStateSyncContract).items,
      }));

    await expect.poll(() => guestAuthoritySync.synced).toBe(true);
    await expect.poll(() => guestSessionsSync.synced).toBe(true);
    await expect.poll(() => guestWorkspacesSync.synced).toBe(true);

    const policy = harnessScope.get(accessMod.AccessPolicyService);
    // Guest sees ONLY sShared + sSubagent (SubagentOrigin), NOT sFork, sSidechat, or sSibling!
    expect(guestSessionsSync.items.map((item) => item.id).sort()).toEqual(
      [sShared, sSubagent].sort(),
    );
    expect(guestWorkspacesSync.items).toEqual([]);
    expect(
      policy.can(
        guestAuthoritySync.value!,
        sessionAccess.SessionReadCapability.create(),
        sharedRes,
      ),
    ).toBe(true);
    expect(
      policy.can(
        guestAuthoritySync.value!,
        sessionAccess.SessionReadCapability.create(),
        subagentRes,
      ),
    ).toBe(true);
    expect(
      policy.can(
        guestAuthoritySync.value!,
        sessionAccess.SessionPromptCapability.create(),
        sharedRes,
      ),
    ).toBe(false);

    // Live update #1: add workspace w1 read grant alongside session read grant
    await ownerShareRpc.update({
      id: shareId,
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, sharedRes],
          capabilities: [sessionAccess.SessionReadCapability.create()],
        }),
        accessMod.AccessGrant.create({
          path: [hRes, w1Res],
          capabilities: [fsAccess.FsReadCapability.create()],
        }),
      ],
    });
    await expect.poll(() => guestWorkspacesSync.items.map((w) => w.id)).toEqual([w1Id]);
    // Sibling private session sSibling in w1 MUST STILL NOT LEAK!
    expect(guestSessionsSync.items.map((item) => item.id).sort()).toEqual(
      [sShared, sSubagent].sort(),
    );
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: shareId,
          cookie: sameBrowserBothCookies,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.read.route,
          input: { path: w1Root.join("subdir-a/allowed.txt") },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: shareId,
          cookie: sameBrowserBothCookies,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.mkdir.route,
          input: { path: w1Root.join("subdir-a/nope") },
        })
      ).status,
    ).toBe(403);

    // Live update #2: upgrade viewer -> collaborator (SessionPromptCapability) on open StateSync stream!
    await ownerShareRpc.update({
      id: shareId,
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, sharedRes],
          capabilities: [sessionAccess.SessionPromptCapability.create()],
        }),
      ],
    });
    await expect
      .poll(() =>
        policy.can(
          guestAuthoritySync.value!,
          sessionAccess.SessionPromptCapability.create(),
          sharedRes,
        ),
      )
      .toBe(true);
    await expect.poll(() => guestWorkspacesSync.items).toEqual([]);

    const pushPendingRes = await httpTransportCall(origin, {
      shareQuery: shareId,
      cookie: sameBrowserBothCookies,
      harnessId: localHarnessId,
      scope: [sShared],
      route: chatQueueContract.ChatQueueRpcContract.endpoints.push.route,
      input: {
        target: "pending",
        messages: [
          llmMod.UserMessage.create({
            id: mid("m-collab-start"),
            content: [llmMod.TextBlock.create({ text: "start turn" })],
          }),
        ],
      },
    });
    expect(pushPendingRes.status).toBe(200);

    const pushQueueRes = await httpTransportCall(origin, {
      shareQuery: shareId,
      cookie: sameBrowserBothCookies,
      harnessId: localHarnessId,
      scope: [sShared],
      route: chatQueueContract.ChatQueueRpcContract.endpoints.push.route,
      input: {
        target: "queue",
        messages: [
          llmMod.UserMessage.create({
            id: mid("m-collab-1"),
            content: [llmMod.TextBlock.create({ text: "hello from collaborator" })],
          }),
        ],
      },
    });
    expect(pushQueueRes.status).toBe(200);

    const sessionScopeOnServer = sessionManager.sessions.get(sShared)!.scope;
    const queuedItems = sessionScopeOnServer.get(chatQueueMod.ChatQueueService).queueHost.items;
    const stamped = queuedItems
      .find((m) => m.id === "m-collab-1")
      ?.meta?.get(llmAccess.messagePrincipalField);
    expect(stamped).toBeInstanceOf(shareMod.ShareAccessPrincipal);
    expect((stamped as InstanceType<typeof shareMod.ShareAccessPrincipal>).shareId).toBe(shareId);

    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: shareId,
          cookie: sameBrowserBothCookies,
          harnessId: localHarnessId,
          scope: [sShared],
          route: chatControlContract.ChatControlRpcContract.endpoints.abort.route,
        })
      ).status,
    ).toBe(403);

    // Live update #3: downgrade collaborator -> viewer (SessionReadCapability) on open stream!
    await ownerShareRpc.update({
      id: shareId,
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, sharedRes],
          capabilities: [sessionAccess.SessionReadCapability.create()],
        }),
      ],
    });
    await expect
      .poll(() =>
        policy.can(
          guestAuthoritySync.value!,
          sessionAccess.SessionPromptCapability.create(),
          sharedRes,
        ),
      )
      .toBe(false);
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: shareId,
          cookie: sameBrowserBothCookies,
          harnessId: localHarnessId,
          scope: [sShared],
          route: chatQueueContract.ChatQueueRpcContract.endpoints.push.route,
          input: {
            target: "queue",
            messages: [
              llmMod.UserMessage.create({
                id: mid("m-after-downgrade"),
                content: [llmMod.TextBlock.create({ text: "denied after downgrade" })],
              }),
            ],
          },
        })
      ).status,
    ).toBe(403);

    // --- WORKSPACE & FsAccessResource SUBDIRECTORY CONTAINMENT (READ vs WRITE) + LOGOUT ---
    const subdirShare = await ownerShareRpc.create({
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, fsAccess.FsAccessResource.create({ path: w1Root.join("subdir-a") })],
          capabilities: [fsAccess.FsReadCapability.create()],
        }),
      ],
    });
    const subdirRedeem = await fetch(`${origin}/api/auth/share`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ shareId: subdirShare.share.id, secret: subdirShare.secret }),
    });
    const subdirCookie = extractCookiePair(subdirRedeem.headers.get("set-cookie"));
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: subdirShare.share.id,
          cookie: subdirCookie,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.read.route,
          input: { path: w1Root.join("subdir-a/allowed.txt") },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: subdirShare.share.id,
          cookie: subdirCookie,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.read.route,
          input: { path: w1Root.join("subdir-b/secret.txt") },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: subdirShare.share.id,
          cookie: subdirCookie,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.mkdir.route,
          input: { path: w1Root.join("subdir-a/denied-write") },
        })
      ).status,
    ).toBe(403);

    // Upgrade subdirShare to FsWriteCapability -> mkdir inside subdir-a succeeds, outside subdir-a still 403!
    await ownerShareRpc.update({
      id: subdirShare.share.id,
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, fsAccess.FsAccessResource.create({ path: w1Root.join("subdir-a") })],
          capabilities: [fsAccess.FsWriteCapability.create()],
        }),
      ],
    });
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: subdirShare.share.id,
          cookie: subdirCookie,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.mkdir.route,
          input: { path: w1Root.join("subdir-a/allowed-dir") },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: subdirShare.share.id,
          cookie: subdirCookie,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.mkdir.route,
          input: { path: w1Root.join("subdir-b/forbidden-dir") },
        })
      ).status,
    ).toBe(403);

    // POST /api/auth/share/logout revokes only that browser's share session & expires cookie
    const logoutRes = await fetch(
      `${origin}/api/auth/share/logout?share=${encodeURIComponent(subdirShare.share.id)}`,
      {
        method: "POST",
        headers: { origin, cookie: subdirCookie },
      },
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: subdirShare.share.id,
          cookie: subdirCookie,
          harnessId: localHarnessId,
          route: fsContract.FsRpcContract.endpoints.read.route,
          input: { path: w1Root.join("subdir-a/allowed.txt") },
        })
      ).status,
    ).toBe(401);

    // --- LIVE WEBSOCKET 4403 DISCONNECT ON REVOKE & MID-STREAM EXPIRY (OWNER WS UNAFFECTED!) ---
    const expiringShare = await ownerShareRpc.create({
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, sharedRes],
          capabilities: [sessionAccess.SessionReadCapability.create()],
          constraints: [
            accessMod.ExpiresAtAccessConstraint.create({ expiresAt: Date.now() + 250 }),
          ],
        }),
      ],
    });
    const expiringRedeem = await fetch(`${origin}/api/auth/share`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ shareId: expiringShare.share.id, secret: expiringShare.secret }),
    });
    const expiringCookie = extractCookiePair(expiringRedeem.headers.get("set-cookie"));

    const ownerWs = new WebSocket(`ws://127.0.0.1:${port}/api/transport/ws`, {
      headers: { origin, cookie: sameBrowserBothCookies },
    } as never);
    const guestWs = new WebSocket(
      `ws://127.0.0.1:${port}/api/transport/ws?share=${encodeURIComponent(shareId)}`,
      { headers: { origin, cookie: sameBrowserBothCookies } } as never,
    );
    const expiringWs = new WebSocket(
      `ws://127.0.0.1:${port}/api/transport/ws?share=${encodeURIComponent(expiringShare.share.id)}`,
      { headers: { origin, cookie: expiringCookie } } as never,
    );
    cleanups.push(() => {
      ownerWs.close();
      guestWs.close();
      expiringWs.close();
    });

    await Promise.all(
      [ownerWs, guestWs, expiringWs].map(
        (ws) =>
          new Promise<void>((resolve, reject) => {
            ws.addEventListener("open", () => resolve(), { once: true });
            ws.addEventListener("error", () => reject(new Error("WS open failed")), { once: true });
          }),
      ),
    );

    const expiringCloseCode = new Promise<number>((resolve) => {
      expiringWs.addEventListener("close", (event) => resolve(event.code), { once: true });
    });
    const guestCloseCode = new Promise<number>((resolve) => {
      guestWs.addEventListener("close", (event) => resolve(event.code), { once: true });
    });

    // Expiring share WS automatically closes with 4403 when ExpiresAtAccessConstraint expires!
    await expect(expiringCloseCode).resolves.toBe(4403);
    expect(ownerWs.readyState).toBe(WebSocket.OPEN);
    expect(guestWs.readyState).toBe(WebSocket.OPEN);

    // Revoking shareId immediately closes guestWs with 4403 and wipes its http_sessions without touching ownerWs!
    await expect(ownerShareRpc.revoke({ id: shareId })).resolves.toBe(true);
    await expect(guestCloseCode).resolves.toBe(4403);
    expect(ownerWs.readyState).toBe(WebSocket.OPEN);

    expect(
      (
        await httpTransportCall(origin, {
          shareQuery: shareId,
          cookie: sameBrowserBothCookies,
          harnessId: localHarnessId,
          scope: [sShared],
          route: chatControlContract.ChatControlRpcContract.endpoints.abort.route,
        })
      ).status,
    ).toBe(401);

    // --- AUTOMATIC TARGET REVOCATION WHEN SHARED SESSION OR WORKSPACE IS DELETED ---
    const siblingShare = await ownerShareRpc.create({
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, sessionAccess.SessionAccessResource.create({ sessionId: sSibling })],
          capabilities: [sessionAccess.SessionReadCapability.create()],
        }),
      ],
    });
    expect(shares.shares.has(siblingShare.share.id)).toBe(true);
    await sessionManager.remove(sSibling);
    expect(shares.shares.has(siblingShare.share.id)).toBe(false);

    const w2Share = await ownerShareRpc.create({
      grants: [
        accessMod.AccessGrant.create({
          path: [hRes, w2Res],
          capabilities: [fsAccess.FsReadCapability.create()],
        }),
      ],
    });
    expect(shares.shares.has(w2Share.share.id)).toBe(true);
    const w2Index = catalog.host.items.findIndex((w) => w.id === w2Id);
    catalog.host.items.splice(w2Index, 1);
    expect(shares.shares.has(w2Share.share.id)).toBe(false);
  });

  it("defaults web server to 0.0.0.0, syncs lanOrigin, and admits plain-HTTP LAN share cookies", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    onTestFinished(() => vi.unstubAllEnvs());
    const { createWebServer } = await import("../../apps/web/server.ts");
    const { ShareHostStateSyncContract } = await import("../../packages/share-host/src/contract.ts");
    const web = await createWebServer({
      server: { port: 0, watch: null, preTransformRequests: false },
    });
    try {
      await web.listen();
      const addr = web.httpServer.address() as AddressInfo;
      expect(addr.address).toBe("0.0.0.0");

      const localOrigin = `http://127.0.0.1:${addr.port}`;
      const ownerLoginRes = await fetch(`${localOrigin}/api/auth/login`, {
        method: "POST",
        headers: { origin: localOrigin, "content-type": "application/json" },
        body: JSON.stringify({ password: web.accessToken.token }),
      });
      const ownerCookie = ownerLoginRes.headers.get("set-cookie")!.split(";")[0]!;

      // Owner creates a share over 127.0.0.1 and guest redeems over plain HTTP LAN IP
      const createdRes = await httpTransportCall(localOrigin, {
        cookie: ownerCookie,
        scope: [],
        route: shareContract.ShareRpcContract.endpoints.create.route,
        input: {
          grants: [
            accessMod.AccessGrant.create({
              path: [
                sessionAccess.SessionAccessResource.create({ sessionId: "s-lan" as SessionId }),
              ],
              capabilities: [sessionAccess.SessionReadCapability.create()],
            }),
          ],
        },
      });
      expect(createdRes.status).toBe(200);
      const created = variantsMod.deserializeValue(JSON.parse(String(createdRes.json.result))) as {
        share: ShareRecord;
        secret: string;
      };

      const { networkInterfaces } = await import("node:os");
      const lanIp = Object.values(networkInterfaces())
        .flat()
        .find((e) => e && e.family === "IPv4" && !e.internal)?.address;
      if (!lanIp) return;
      const lanOrigin = `http://${lanIp}:${addr.port}`;

      // Guest redeems over plain HTTP LAN origin (no Sec-Fetch-Site header sent by browsers)
      const redeemRes = await fetch(`${lanOrigin}/api/auth/share`, {
        method: "POST",
        headers: { origin: lanOrigin, "content-type": "application/json" },
        body: JSON.stringify({ shareId: created.share.id, secret: created.secret }),
      });
      expect(redeemRes.status).toBe(200);
      const shareCookie = redeemRes.headers.get("set-cookie")!.split(";")[0]!;

      // Subsequent GET /api/auth/status & GET /s/<id> with cookie and WITHOUT Sec-Fetch-Site must succeed
      const statusRes = await fetch(`${lanOrigin}/api/auth/status`, {
        headers: { cookie: shareCookie, referer: `${lanOrigin}/s/${created.share.id}` },
      });
      expect(statusRes.status).toBe(200);
      expect(await statusRes.json()).toEqual({ authRequired: true, authenticated: true });

      const docRes = await fetch(`${lanOrigin}/s/${created.share.id}`, {
        headers: { cookie: shareCookie },
      });
      expect(docRes.status).toBe(200);
      expect(await docRes.text()).not.toContain("/api/auth/share");
    } finally {
      await web.close();
    }
  }, 30_000);
});
