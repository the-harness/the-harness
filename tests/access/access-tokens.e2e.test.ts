import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { AccessPrincipal } from "../../packages/access/src/index.ts";
import type {
  AccessTokenSummary,
  AccessTokensRpcContract as AccessTokensRpcContractType,
} from "../../packages/access-token/src/contract.ts";
import type { GatewayPeer, GatewayRouter } from "../../packages/gateway/src/index.ts";
import type { RpcClient } from "../../packages/rpc/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import type { ReadonlySyncedArrayClient } from "../../packages/state-sync/src/index.ts";
import type {
  TransportCallOptions,
  TransportClient as TransportClientType,
  TransportPayload,
} from "../../packages/transport/src/index.ts";
import type { WorkspaceId } from "../../packages/workspace-catalog/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type ReactivityMod = typeof import("reactivity");
type AccessMod = typeof import("../../packages/access/src/index.ts");
type AccessSetupsMod = typeof import("../../packages/access/src/setups.ts");
type AccessTokenMod = typeof import("../../packages/access-token/src/index.ts");
type AccessTokenContractMod = typeof import("../../packages/access-token/src/contract.ts");
type AccessTokenSetupsMod = typeof import("../../packages/access-token/src/setups.ts");
type WebGatewayMod = typeof import("../../apps/web/src/server/gateway.ts");
type DiMod = typeof import("../../packages/di/src/index.ts");
type FsAccessMod = typeof import("../../packages/fs/src/access.ts");
type GatewayAccessMod = typeof import("../../packages/gateway/src/access.ts");
type GatewayMod = typeof import("../../packages/gateway/src/index.ts");
type GatewayWebMod = typeof import("../../packages/gateway/src/web.ts");
type HttpAccessControlMod = typeof import("../../packages/http-access-control/src/index.ts");
type RpcMod = typeof import("../../packages/rpc/src/index.ts");
type SessionAccessMod = typeof import("../../packages/session-manager/src/access.ts");
type SqliteMod = typeof import("../../packages/sqlite/src/index.ts");
type StateSyncMod = typeof import("../../packages/state-sync/src/index.ts");
type TransportMod = typeof import("../../packages/transport/src/index.ts");
type WorkspaceAccessMod = typeof import("../../packages/workspace-catalog/src/access.ts");

let modules: HarnessModules;
let reactivity: ReactivityMod;
let accessMod: AccessMod;
let accessSetups: AccessSetupsMod;
let accessTokenMod: AccessTokenMod;
let accessTokenContract: AccessTokenContractMod;
let accessTokenSetups: AccessTokenSetupsMod;
let webGateway: WebGatewayMod;
let di: DiMod;
let fsAccess: FsAccessMod;
let gatewayAccess: GatewayAccessMod;
let gatewayMod: GatewayMod;
let gatewayWeb: GatewayWebMod;
let httpAccessControl: HttpAccessControlMod;
let rpcMod: RpcMod;
let sessionAccess: SessionAccessMod;
let sqliteMod: SqliteMod;
let stateSyncMod: StateSyncMod;
let transportMod: TransportMod;
let workspaceAccess: WorkspaceAccessMod;

beforeAll(async () => {
  const resolveWorkspaceFile = (rel: string) =>
    fileURLToPath(new URL(`../../${rel}`, import.meta.url));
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
    accessMod,
    accessSetups,
    accessTokenMod,
    accessTokenContract,
    accessTokenSetups,
    webGateway,
    di,
    fsAccess,
    gatewayAccess,
    gatewayMod,
    gatewayWeb,
    httpAccessControl,
    rpcMod,
    sessionAccess,
    sqliteMod,
    stateSyncMod,
    transportMod,
    workspaceAccess,
  ] = await Promise.all([
    modules.load<ReactivityMod>("reactivity"),
    modules.load<AccessMod>("/packages/access/src/index.ts"),
    modules.load<AccessSetupsMod>("/packages/access/src/setups.ts"),
    modules.load<AccessTokenMod>("/packages/access-token/src/index.ts"),
    modules.load<AccessTokenContractMod>("/packages/access-token/src/contract.ts"),
    modules.load<AccessTokenSetupsMod>("/packages/access-token/src/setups.ts"),
    modules.load<WebGatewayMod>("/apps/web/src/server/gateway.ts"),
    modules.load<DiMod>("/packages/di/src/index.ts"),
    modules.load<FsAccessMod>("/packages/fs/src/access.ts"),
    modules.load<GatewayAccessMod>("/packages/gateway/src/access.ts"),
    modules.load<GatewayMod>("/packages/gateway/src/index.ts"),
    modules.load<GatewayWebMod>("/packages/gateway/src/web.ts"),
    modules.load<HttpAccessControlMod>("/packages/http-access-control/src/index.ts"),
    modules.load<RpcMod>("/packages/rpc/src/index.ts"),
    modules.load<SessionAccessMod>("/packages/session-manager/src/access.ts"),
    modules.load<SqliteMod>("/packages/sqlite/src/index.ts"),
    modules.load<StateSyncMod>("/packages/state-sync/src/index.ts"),
    modules.load<TransportMod>("/packages/transport/src/index.ts"),
    modules.load<WorkspaceAccessMod>("/packages/workspace-catalog/src/access.ts"),
  ]);
});

afterAll(async () => {
  await modules?.close();
});

const sid = (id: string) => id as SessionId;
const wid = (id: string) => id as WorkspaceId;

function httpNavigate(
  origin: string,
  path: string,
): Promise<{ readonly status: number | undefined; readonly setCookie: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      origin,
      {
        path,
        method: "GET",
        headers: {
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
      },
      (res) => {
        res.resume();
        const rawCookie = res.headers["set-cookie"];
        resolve({
          status: res.statusCode,
          setCookie: Array.isArray(rawCookie) ? rawCookie[0] : rawCookie,
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function httpTransportCall(
  origin: string,
  options: {
    readonly bearerToken?: string;
    readonly cookie?: string;
    readonly harnessId?: string;
    readonly scope?: readonly string[];
    readonly route: string;
    readonly input?: unknown;
  },
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const meta = encodeURIComponent(
    JSON.stringify({
      harnessId: options.harnessId,
      scope: options.scope ?? [],
      route: options.route,
      input: options.input !== undefined ? JSON.stringify(options.input) : undefined,
    }),
  );
  const headers: Record<string, string> = {
    Origin: origin,
    "x-harness-meta": meta,
    "content-type": "application/json",
  };
  if (options.bearerToken !== undefined) {
    headers.Authorization = `Bearer ${options.bearerToken}`;
  }
  if (options.cookie !== undefined) {
    headers.Cookie = options.cookie;
  }
  const res = await fetch(`${origin}/api/transport/call`, {
    method: "POST",
    headers,
    body: "",
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = { raw: text };
    }
  }
  return { status: res.status, json };
}

describe("AccessTokenService, orthogonal AccessGrants, and Gateway management contracts", () => {
  it("supports AccessAuthority.active() zero-allocation fast path, subset filtering, and nextAccessExpiry()", () => {
    const now = 1_700_000_000_000;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      const empty = accessMod.AccessAuthority.none();
      expect(empty.active()).toBeNull();
      expect(accessMod.hasActiveGrant(empty)).toBe(false);

      const owner = accessMod.AccessAuthority.full(accessMod.OwnerAccessPrincipal.create());
      expect(owner.active()).toBe(owner);
      expect(accessMod.hasActiveGrant(owner)).toBe(true);

      const expiredGrant = accessMod.AccessGrant.create({
        path: [],
        capabilities: [fsAccess.FsWriteCapability.create()],
        constraints: [accessMod.ExpiresAtAccessConstraint.create({ expiresAt: now - 1 })],
      });
      const futureGrant = accessMod.AccessGrant.create({
        path: [],
        capabilities: [fsAccess.FsReadCapability.create()],
        constraints: [accessMod.ExpiresAtAccessConstraint.create({ expiresAt: now + 5_000 })],
      });
      const laterGrant = accessMod.AccessGrant.create({
        path: [],
        capabilities: [sessionAccess.SessionReadCapability.create()],
        constraints: [accessMod.ExpiresAtAccessConstraint.create({ expiresAt: now + 20_000 })],
      });

      const mixed = accessMod.AccessAuthority.create({
        principal: accessMod.OwnerAccessPrincipal.create(),
        grants: [expiredGrant, futureGrant],
      });
      const activeSubset = mixed.active();
      expect(activeSubset).not.toBeNull();
      expect(activeSubset).not.toBe(mixed);
      expect(activeSubset!.grants).toHaveLength(1);
      expect(activeSubset!.grants[0]).toBe(futureGrant);

      expect(accessMod.nextAccessExpiry([[expiredGrant]])).toBeUndefined();
      expect(accessMod.nextAccessExpiry([[expiredGrant, laterGrant], [futureGrant]])).toBe(
        now + 5_000,
      );

      vi.setSystemTime(now + 10_000);
      expect(mixed.active()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("unifies owner root token and scoped htk_ tokens under synchronous verify() and persists across SQLite reload", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "harness-access-token-test-"));
    const dbPath = join(tempDir, "tokens.sqlite");
    const w1 = wid("ws-alpha");

    const scope1 = di.Scope.createRoot({ id: "owner-root" });
    let persistedRootToken = "";
    let mintedToken = "";
    let mintedId = "";

    try {
      scope1.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        accessTokenMod.AccessTokenService,
      ]);
      await scope1.ready();

      const tokens = scope1.get(accessTokenMod.AccessTokenService);
      expect(tokens.verify("   ")).toBeNull();

      const initialRoot = tokens.token;
      expect(initialRoot).toMatch(/^[\w-]{43}$/);
      const initialRootGetter = tokens.verify(initialRoot);
      expect(initialRootGetter).not.toBeNull();
      expect(initialRootGetter!()?.principal).toBeInstanceOf(accessMod.OwnerAccessPrincipal);

      // reset() rotates persisted root token AND immediately invalidates prior live root-token getters
      await tokens.reset();
      persistedRootToken = tokens.token;
      expect(persistedRootToken).not.toBe(initialRoot);
      expect(initialRootGetter!()).toBeNull();
      expect(tokens.verify(initialRoot)).toBeNull();

      const rotatedRootGetter = tokens.verify(persistedRootToken);
      expect(rotatedRootGetter).not.toBeNull();
      expect(rotatedRootGetter!()?.principal).toBeInstanceOf(accessMod.OwnerAccessPrincipal);

      const wsPath = [
        gatewayAccess.HarnessAccessResource.create({ harnessId: "h-local" }),
        workspaceAccess.WorkspaceAccessResource.create({ workspaceId: w1 }),
      ];

      expect(() =>
        tokens.create({
          name: "   ",
          grants: [
            accessMod.AccessGrant.create({
              path: wsPath,
              capabilities: [fsAccess.FsReadCapability.create()],
            }),
          ],
        }),
      ).toThrow(/name must not be empty/);
      expect(() => tokens.create({ name: "Empty Grants", grants: [] })).toThrow(
        /at least one grant/,
      );
      expect(() =>
        tokens.create({
          name: "Already Expired",
          grants: [
            accessMod.AccessGrant.create({
              path: wsPath,
              capabilities: [fsAccess.FsReadCapability.create()],
              constraints: [
                accessMod.ExpiresAtAccessConstraint.create({ expiresAt: Date.now() - 1_000 }),
              ],
            }),
          ],
        }),
      ).toThrow(/at least one active grant/);

      const created = tokens.create({
        name: "CI Pipeline",
        grants: [
          accessMod.AccessGrant.create({
            path: wsPath,
            capabilities: [
              fsAccess.FsReadCapability.create(),
              sessionAccess.SessionCreateCapability.create(),
            ],
          }),
          accessMod.AccessGrant.create({
            path: wsPath,
            capabilities: [sessionAccess.SessionManageCapability.create()],
            constraints: [sessionAccess.SessionCreatorAccessConstraint.create()],
          }),
        ],
      });
      expect(created.token).toMatch(/^htk_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/);
      expect(created.summary.tokenPrefix).toBe(`htk_${created.summary.id}`);
      expect(tokens.tokens.get(created.summary.id)?.name).toBe("CI Pipeline");

      // Scoped htk_ token resolves to AccessTokenPrincipal, never OwnerAccessPrincipal
      const scopedGetter = tokens.verify(created.token);
      expect(scopedGetter).not.toBeNull();
      expect(scopedGetter!()?.principal).toBeInstanceOf(accessTokenMod.AccessTokenPrincipal);
      expect(scopedGetter!()?.principal).not.toBeInstanceOf(accessMod.OwnerAccessPrincipal);
      expect(tokens.tokens.get(created.summary.id)?.lastUsedAt).toBeTypeOf("number");

      mintedToken = created.token;
      mintedId = created.summary.id;

      // Pure revoke(id) deletes token and immediately invalidates live getters
      const tempCreated = tokens.create({
        name: "Ephemeral Token",
        grants: [
          accessMod.AccessGrant.create({
            path: [],
            capabilities: [fsAccess.FsReadCapability.create()],
          }),
        ],
      });
      const tempGetter = tokens.verify(tempCreated.token)!;
      expect(tempGetter()).not.toBeNull();
      expect(tokens.revoke(tempCreated.summary.id)).toBe(true);
      expect(tempGetter()).toBeNull();
      expect(tokens.verify(tempCreated.token)).toBeNull();
      expect(tokens.revoke(tempCreated.summary.id)).toBe(false);

      await scope1.get(sqliteMod.SqliteService).close();
    } finally {
      scope1.dispose();
    }

    // Reload both access_tokens and scoped_access_tokens from disk in a fresh Scope
    const scope2 = di.Scope.createRoot({ id: "reloaded-root" });
    try {
      scope2.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
        accessTokenMod.AccessTokenService,
      ]);
      await scope2.ready();

      const reloaded = scope2.get(accessTokenMod.AccessTokenService);
      expect(reloaded.token).toBe(persistedRootToken);
      expect(reloaded.tokens.size).toBe(1);
      expect(reloaded.tokens.get(mintedId as never)?.name).toBe("CI Pipeline");

      const getter = reloaded.verify(mintedToken);
      expect(getter).not.toBeNull();
      expect(getter!()?.principal).toBeInstanceOf(accessTokenMod.AccessTokenPrincipal);
      expect(
        reloaded.verify(`${mintedToken.slice(0, -1)}${mintedToken.endsWith("A") ? "B" : "A"}`),
      ).toBeNull();
      await scope2.get(sqliteMod.SqliteService).close();
    } finally {
      scope2.dispose();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("enforces login-link isolation, Bearer fail-closed precedence over Cookie, setups.ts covers() attenuation, and live WS revoke/expiry", async () => {
    const hLocal = "h-local";
    const w1 = wid("ws-1");
    const w2 = wid("ws-2");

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

    const sessionMeta = new Map<
      SessionId,
      { readonly workspaceId: WorkspaceId; readonly creator: AccessPrincipal }
    >();
    let nextSessionNum = 1;

    const SimHarnessContract = rpcMod.defineRpcContract("sim-harness", {
      readWorkspace: rpcMod.rpc.call(z.object({ workspaceId: z.string() }), z.string()),
      writeWorkspace: rpcMod.rpc.call(z.object({ workspaceId: z.string() }), z.string()),
      createSession: rpcMod.rpc.call(z.object({ workspaceId: z.string() }), z.string()),
      readSession: rpcMod.rpc.call(z.object({ sessionId: z.string() }), z.string()),
      promptSession: rpcMod.rpc.call(z.object({ sessionId: z.string() }), z.string()),
      manageSession: rpcMod.rpc.call(z.object({ sessionId: z.string() }), z.string()),
      adminAction: rpcMod.rpc.call(z.void(), z.string()),
    });

    const harnessScope = di.Scope.createRoot({ id: "harness:h-local" });
    const gatewayScope = di.Scope.createRoot({ id: "gateway" });
    let access!: InstanceType<typeof httpAccessControl.HttpAccessControlService>;
    const internal = createHttpServer();
    const httpServer = createHttpServer(async (req, res) => {
      if (await access.handleRequest(req, res)) return;
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname.startsWith("/api/transport/")) {
        internal.emit("request", req, res);
        return;
      }
      res.writeHead(200).end("ok");
    });
    httpServer.on("upgrade", (req, socket, head) => {
      internal.emit("upgrade", req, socket, head);
    });

    try {
      harnessScope.provideAll([
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
        stateSyncMod.StateSyncServerService,
        accessMod.AccessPolicyService,
      ]);
      await harnessScope.ready();

      harnessScope.setup(() => {
        const policy = di.inject(accessMod.AccessPolicyService);
        accessSetups.useTransportAccessMiddleware();
        accessSetups.useAccessStateSyncHandlers();

        policy.hooks.parents.use((resource, next) => {
          const base = [...next()];
          if (resource instanceof sessionAccess.SessionAccessResource) {
            const info = sessionMeta.get(resource.sessionId);
            if (info) {
              base.push(
                workspaceAccess.WorkspaceAccessResource.create({ workspaceId: info.workspaceId }),
              );
            }
          }
          return base;
        });

        policy.hooks.constraint.use(({ constraint, ctx }, next) => {
          if (constraint instanceof sessionAccess.SessionCreatorAccessConstraint) {
            if (!(ctx.resource instanceof sessionAccess.SessionAccessResource)) return false;
            const info = sessionMeta.get(ctx.resource.sessionId);
            return info !== undefined && ctx.authority.principal.equals(info.creator);
          }
          return next();
        });

        policy.useGuard(
          [
            SimHarnessContract.endpoints.readWorkspace.route,
            SimHarnessContract.endpoints.writeWorkspace.route,
            SimHarnessContract.endpoints.createSession.route,
            SimHarnessContract.endpoints.readSession.route,
            SimHarnessContract.endpoints.promptSession.route,
            SimHarnessContract.endpoints.manageSession.route,
          ],
          () => true,
        );

        di.inject(rpcMod.RpcServerService).useHandlers(SimHarnessContract, {
          readWorkspace({ workspaceId }, ctx) {
            const ws = workspaceAccess.WorkspaceAccessResource.create({
              workspaceId: wid(workspaceId),
            });
            policy.forRequest(ctx.meta).assert(fsAccess.FsReadCapability.create(), ws);
            return `read:${workspaceId}`;
          },
          writeWorkspace({ workspaceId }, ctx) {
            const ws = workspaceAccess.WorkspaceAccessResource.create({
              workspaceId: wid(workspaceId),
            });
            policy.forRequest(ctx.meta).assert(fsAccess.FsWriteCapability.create(), ws);
            return `wrote:${workspaceId}`;
          },
          createSession({ workspaceId }, ctx) {
            const wsId = wid(workspaceId);
            const reqAccess = policy.forRequest(ctx.meta);
            reqAccess.assert(
              sessionAccess.SessionCreateCapability.create(),
              workspaceAccess.WorkspaceAccessResource.create({ workspaceId: wsId }),
            );
            const id = sid(`sess-${nextSessionNum++}`);
            sessionMeta.set(id, { workspaceId: wsId, creator: reqAccess.authority.principal });
            return id;
          },
          readSession({ sessionId }, ctx) {
            const res = sessionAccess.SessionAccessResource.create({
              sessionId: sid(sessionId),
            });
            policy.forRequest(ctx.meta).assert(sessionAccess.SessionReadCapability.create(), res);
            return `session:${sessionId}`;
          },
          promptSession({ sessionId }, ctx) {
            const res = sessionAccess.SessionAccessResource.create({
              sessionId: sid(sessionId),
            });
            policy.forRequest(ctx.meta).assert(sessionAccess.SessionPromptCapability.create(), res);
            return `prompted:${sessionId}`;
          },
          manageSession({ sessionId }, ctx) {
            const res = sessionAccess.SessionAccessResource.create({
              sessionId: sid(sessionId),
            });
            policy.forRequest(ctx.meta).assert(sessionAccess.SessionManageCapability.create(), res);
            return `managed:${sessionId}`;
          },
          adminAction() {
            return "admin-ok";
          },
        });
      });

      const ownerSessionW1 = sid("sess-owner-private");
      sessionMeta.set(ownerSessionW1, {
        workspaceId: w1,
        creator: accessMod.OwnerAccessPrincipal.create(),
      });

      const rootToken = "root-owner-secret";
      const origins = reactivity.shallowRef<readonly string[]>(["http://127.0.0.1"]);
      gatewayScope.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
        di.createDescriptor(accessTokenMod.AccessTokenService, rootToken),
        di.createDescriptor(
          httpAccessControl.HttpAccessControlService,
          httpAccessControl.resolveHttpAccessOptions({ origins, password: "owner-password" }),
        ),
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
        stateSyncMod.StateSyncServerService,
        accessMod.AccessPolicyService,
      ]);
      await gatewayScope.ready();

      access = gatewayScope.get(httpAccessControl.HttpAccessControlService);
      await access.initialize();
      const accessTokens = gatewayScope.get(accessTokenMod.AccessTokenService);

      gatewayScope.setup(() => {
        accessTokenSetups.useAccessTokensStateSyncHandlers();
        accessTokenSetups.useAccessTokensRpcHandlers();
      });

      const registry = gatewayMod.createHarnessRegistry();
      registry.register({
        meta: { harnessId: hLocal, name: "Local", kind: "local" },
        resolveRuntime: async () => harnessScope.get(transportMod.ServerTransport),
      });
      registry.setDefault(hLocal);

      const router = gatewayMod.createGatewayRouter(registry, {
        gatewayTransport: gatewayScope.get(transportMod.ServerTransport) as InstanceType<
          typeof transportMod.RootServerTransport
        >,
        policy: gatewayScope.get(accessMod.AccessPolicyService),
      });
      gatewayWeb.attachHttpGateway(internal, router, { authenticators: [access] });

      await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
      const port = (httpServer.address() as AddressInfo).port;
      const origin = `http://127.0.0.1:${port}`;
      origins.value = [origin];

      const h1Res = gatewayAccess.HarnessAccessResource.create({ harnessId: hLocal });
      const w1Res = workspaceAccess.WorkspaceAccessResource.create({ workspaceId: w1 });
      const w1Path = [h1Res, w1Res];

      const ownerPeer: GatewayPeer = {
        surfaceId: "owner-client-surface",
        authority: accessMod.AccessAuthority.full(accessMod.OwnerAccessPrincipal.create()),
      };
      const ownerClientScope = di.Scope.createRoot({ id: "owner-client" });
      ownerClientScope.provideAll([
        [
          transportMod.TransportClient,
          di.createDescriptor(PeerTransportAdapter, router.clientForPeer(ownerPeer)),
        ],
        rpcMod.RpcClientService,
        stateSyncMod.StateSyncClientService,
      ]);
      await ownerClientScope.ready();

      let ownerTokensRpc!: RpcClient<typeof AccessTokensRpcContractType>;
      let ownerSyncedTokens!: ReadonlySyncedArrayClient<AccessTokenSummary>;
      ownerClientScope.setup(() => {
        ownerTokensRpc = di
          .inject(rpcMod.RpcClientService)
          .use(accessTokenContract.AccessTokensRpcContract);
        ownerSyncedTokens = di
          .inject(stateSyncMod.StateSyncClientService)
          .use(accessTokenContract.AccessTokensStateSyncContract).items;
      });

      // Mint orthogonal tokens via Gateway AccessTokensRpcContract
      const observerCreated = await ownerTokensRpc.create({
        name: "W1 Observer",
        grants: [
          accessMod.AccessGrant.create({
            path: w1Path,
            capabilities: [
              fsAccess.FsReadCapability.create(),
              sessionAccess.SessionReadCapability.create(),
            ],
          }),
        ],
      });
      const ciACreated = await ownerTokensRpc.create({
        name: "W1 Own Sessions RO",
        grants: [
          accessMod.AccessGrant.create({
            path: w1Path,
            capabilities: [
              fsAccess.FsReadCapability.create(),
              sessionAccess.SessionCreateCapability.create(),
            ],
          }),
          accessMod.AccessGrant.create({
            path: w1Path,
            capabilities: [sessionAccess.SessionManageCapability.create()],
            constraints: [sessionAccess.SessionCreatorAccessConstraint.create()],
          }),
        ],
      });
      const ciBCreated = await ownerTokensRpc.create({
        name: "W1 Own Sessions RW",
        grants: [
          accessMod.AccessGrant.create({
            path: w1Path,
            capabilities: [
              fsAccess.FsWriteCapability.create(),
              sessionAccess.SessionCreateCapability.create(),
            ],
          }),
          accessMod.AccessGrant.create({
            path: w1Path,
            capabilities: [sessionAccess.SessionManageCapability.create()],
            constraints: [sessionAccess.SessionCreatorAccessConstraint.create()],
          }),
        ],
      });
      const operatorCreated = await ownerTokensRpc.create({
        name: "W1 Operator",
        grants: [
          accessMod.AccessGrant.create({
            path: w1Path,
            capabilities: [
              fsAccess.FsWriteCapability.create(),
              sessionAccess.SessionCreateCapability.create(),
              sessionAccess.SessionManageCapability.create(),
            ],
          }),
        ],
      });
      const singleHarnessAdminCreated = await ownerTokensRpc.create({
        name: "Single Harness Admin",
        grants: [
          accessMod.AccessGrant.create({
            path: [h1Res],
            capabilities: [accessMod.AllAccessCapabilities.create()],
          }),
        ],
      });
      const gatewayAdminCreated = await ownerTokensRpc.create({
        name: "Gateway Admin",
        grants: [
          accessMod.AccessGrant.create({
            path: [],
            capabilities: [accessMod.AllAccessCapabilities.create()],
          }),
        ],
      });

      await expect.poll(() => ownerSyncedTokens.items.length).toBe(6);

      // Verify setups.ts monotonic covers() attenuation on create, revoke, and StateSync items!
      const boundedAdminExpiry = Date.now() + 60_000;
      const boundedGatewayAdmin = await ownerTokensRpc.create({
        name: "Bounded Gateway Admin",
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

      const tighterChildRes = await httpTransportCall(origin, {
        bearerToken: boundedGatewayAdmin.token,
        route: accessTokenContract.AccessTokensRpcContract.endpoints.create.route,
        input: {
          name: "Tighter Child",
          grants: [
            accessMod.AccessGrant.serialize(
              accessMod.AccessGrant.create({
                path: [h1Res],
                capabilities: [fsAccess.FsReadCapability.create()],
                constraints: [
                  accessMod.ExpiresAtAccessConstraint.create({
                    expiresAt: boundedAdminExpiry - 10_000,
                  }),
                ],
              }),
            ),
          ],
        },
      });
      expect(tighterChildRes.status).toBe(200);
      const tighterChildId = (
        JSON.parse(String(tighterChildRes.json.result)) as { summary: { id: string } }
      ).summary.id;

      // Bounded admin CANNOT create outliving or unbounded tokens via setups.ts RPC handler
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: boundedGatewayAdmin.token,
            route: accessTokenContract.AccessTokensRpcContract.endpoints.create.route,
            input: {
              name: "Outliving Child",
              grants: [
                accessMod.AccessGrant.serialize(
                  accessMod.AccessGrant.create({
                    path: [],
                    capabilities: [fsAccess.FsReadCapability.create()],
                    constraints: [
                      accessMod.ExpiresAtAccessConstraint.create({
                        expiresAt: boundedAdminExpiry + 10_000,
                      }),
                    ],
                  }),
                ),
              ],
            },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: boundedGatewayAdmin.token,
            route: accessTokenContract.AccessTokensRpcContract.endpoints.create.route,
            input: {
              name: "Unbounded Child",
              grants: [
                accessMod.AccessGrant.serialize(
                  accessMod.AccessGrant.create({
                    path: [],
                    capabilities: [fsAccess.FsReadCapability.create()],
                  }),
                ),
              ],
            },
          })
        ).status,
      ).toBe(403);

      // Bounded admin CANNOT revoke unbounded observer token, CAN revoke tighter child, and StateSync filters by covers()
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: boundedGatewayAdmin.token,
            route: accessTokenContract.AccessTokensRpcContract.endpoints.revoke.route,
            input: { id: observerCreated.summary.id },
          })
        ).status,
      ).toBe(403);

      const boundedPeer: GatewayPeer = {
        surfaceId: `access-token:${boundedGatewayAdmin.summary.id}`,
        authority: accessTokens.verify(boundedGatewayAdmin.token)!,
      };
      const boundedClientScope = di.Scope.createRoot({ id: "bounded-client" });
      boundedClientScope.provideAll([
        [
          transportMod.TransportClient,
          di.createDescriptor(PeerTransportAdapter, router.clientForPeer(boundedPeer)),
        ],
        stateSyncMod.StateSyncClientService,
      ]);
      await boundedClientScope.ready();
      let boundedSyncedTokens!: ReadonlySyncedArrayClient<AccessTokenSummary>;
      boundedClientScope.setup(() => {
        boundedSyncedTokens = di
          .inject(stateSyncMod.StateSyncClientService)
          .use(accessTokenContract.AccessTokensStateSyncContract).items;
      });
      await expect
        .poll(() => boundedSyncedTokens.items.map((t) => t.id).sort())
        .toEqual([boundedGatewayAdmin.summary.id, tighterChildId].sort());
      boundedClientScope.dispose();

      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: boundedGatewayAdmin.token,
            route: accessTokenContract.AccessTokensRpcContract.endpoints.revoke.route,
            input: { id: tighterChildId },
          })
        ).status,
      ).toBe(200);
      await ownerTokensRpc.revoke({ id: boundedGatewayAdmin.summary.id });

      // 1. Login link & Bearer vs Cookie rules:
      // Scoped htk_ token CANNOT mint an Owner login cookie via /?token=htk_...
      const scopedLoginLinkRes = await httpNavigate(
        origin,
        `/?token=${encodeURIComponent(gatewayAdminCreated.token)}`,
      );
      expect(scopedLoginLinkRes.status).toBe(303);
      expect(scopedLoginLinkRes.setCookie).toBeUndefined();

      // Root owner token CAN mint an Owner login cookie via /?token=<rootToken> AND authenticate via Bearer
      const rootLoginLinkRes = await httpNavigate(
        origin,
        `/?token=${encodeURIComponent(rootToken)}`,
      );
      expect(rootLoginLinkRes.status).toBe(303);
      const ownerCookie = rootLoginLinkRes.setCookie!.split(";")[0]!;
      expect(ownerCookie).toContain("harness_session_");

      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: rootToken,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.adminAction.route,
          })
        ).status,
      ).toBe(200);

      expect(
        (
          await httpTransportCall(origin, {
            cookie: ownerCookie,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.adminAction.route,
          })
        ).status,
      ).toBe(200);

      // Explicit invalid Bearer MUST fail closed 401 even when valid browser Cookie is present!
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: "htk_000000000000_invalid000000000000000000000000000000000000",
            cookie: ownerCookie,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readWorkspace.route,
            input: { workspaceId: w1 },
          })
        ).status,
      ).toBe(401);

      // 2. Orthogonal grants verification:
      // Observer reads W1 & Owner's W1 session, denied W2, writes, session creation, and admin routes
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: observerCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readWorkspace.route,
            input: { workspaceId: w1 },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: observerCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readSession.route,
            input: { sessionId: ownerSessionW1 },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: observerCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readWorkspace.route,
            input: { workspaceId: w2 },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: observerCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.promptSession.route,
            input: { sessionId: ownerSessionW1 },
          })
        ).status,
      ).toBe(403);

      // Own-session tokens A (RO) & B (RW) with SessionCreatorAccessConstraint
      const ciCreateRes = await httpTransportCall(origin, {
        bearerToken: ciACreated.token,
        harnessId: hLocal,
        route: SimHarnessContract.endpoints.createSession.route,
        input: { workspaceId: w1 },
      });
      expect(ciCreateRes.status).toBe(200);
      const ciASessionId = JSON.parse(String(ciCreateRes.json.result)) as string;

      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: ciACreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.writeWorkspace.route,
            input: { workspaceId: w1 },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: ciBCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.writeWorkspace.route,
            input: { workspaceId: w1 },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: ciACreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.promptSession.route,
            input: { sessionId: ciASessionId },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: ciACreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.manageSession.route,
            input: { sessionId: ciASessionId },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: ciACreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readSession.route,
            input: { sessionId: ownerSessionW1 },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: ciBCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readSession.route,
            input: { sessionId: ciASessionId },
          })
        ).status,
      ).toBe(403);

      // Workspace operator manages all sessions & writes files in W1, but denied W2 & adminAction
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: operatorCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.manageSession.route,
            input: { sessionId: ownerSessionW1 },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: operatorCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.manageSession.route,
            input: { sessionId: ciASessionId },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: operatorCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readWorkspace.route,
            input: { workspaceId: w2 },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: operatorCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.adminAction.route,
          })
        ).status,
      ).toBe(403);

      // Harness-scoped & Gateway-wide full access can call adminAction on H1
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: singleHarnessAdminCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.adminAction.route,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: gatewayAdminCreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.adminAction.route,
          })
        ).status,
      ).toBe(200);

      // 3. Default-deny Gateway management guards reject non-Gateway-AllAccess tokens (including singleHarnessAdmin!)
      for (const nonGatewayRootToken of [
        observerCreated.token,
        ciACreated.token,
        operatorCreated.token,
        singleHarnessAdminCreated.token,
      ]) {
        const mintAttempt = await httpTransportCall(origin, {
          bearerToken: nonGatewayRootToken,
          route: accessTokenContract.AccessTokensRpcContract.endpoints.create.route,
          input: {
            name: "Escalation Attempt",
            grants: [
              accessMod.AccessGrant.serialize(
                accessMod.AccessGrant.create({
                  path: [],
                  capabilities: [fsAccess.FsReadCapability.create()],
                }),
              ),
            ],
          },
        });
        expect(mintAttempt.status).toBe(403);

        const revokeAttempt = await httpTransportCall(origin, {
          bearerToken: nonGatewayRootToken,
          route: accessTokenContract.AccessTokensRpcContract.endpoints.revoke.route,
          input: { id: observerCreated.summary.id },
        });
        expect(revokeAttempt.status).toBe(403);

        const scopedPeer: GatewayPeer = {
          surfaceId: `access-token:${nonGatewayRootToken.slice(4, 16)}`,
          authority: accessTokens.verify(nonGatewayRootToken)!,
        };
        const scopedClient = router.clientForPeer(scopedPeer);
        await expect(
          scopedClient
            .stream(accessTokenContract.AccessTokensStateSyncContract.endpoints.items.readRoute)
            [Symbol.asyncIterator]()
            .next(),
        ).rejects.toThrow(/Forbidden:/);
      }

      // 4. Live WebSocket mid-stream revocation & automatic ExpiresAt expiry
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/transport/ws`, {
        headers: { Authorization: `Bearer ${ciACreated.token}` },
      } as never);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", () => reject(new Error("WebSocket open failed")), {
          once: true,
        });
      });
      const wsReplyPromise = new Promise<Record<string, unknown>>((resolve) => {
        ws.addEventListener(
          "message",
          (event) => resolve(JSON.parse(String(event.data)) as Record<string, unknown>),
          { once: true },
        );
      });
      ws.send(
        JSON.stringify({
          type: "request",
          id: "ws-req-1",
          harnessId: hLocal,
          scope: [],
          route: SimHarnessContract.endpoints.readSession.route,
          body: JSON.stringify({ sessionId: ciASessionId }),
        }),
      );
      expect((await wsReplyPromise).ok).toBe(true);

      const closeCodePromise = new Promise<number>((resolve) => {
        ws.addEventListener("close", (event) => resolve(event.code), { once: true });
      });

      await expect(ownerTokensRpc.revoke({ id: ciACreated.summary.id })).resolves.toBe(true);
      await expect(closeCodePromise).resolves.toBe(4403);

      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: ciACreated.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readWorkspace.route,
            input: { workspaceId: w1 },
          })
        ).status,
      ).toBe(401);

      const shortLived = await ownerTokensRpc.create({
        name: "Short-Lived Observer",
        grants: [
          accessMod.AccessGrant.create({
            path: [h1Res],
            capabilities: [fsAccess.FsReadCapability.create()],
            constraints: [
              accessMod.ExpiresAtAccessConstraint.create({ expiresAt: Date.now() + 150 }),
            ],
          }),
        ],
      });
      const expiringWs = new WebSocket(`ws://127.0.0.1:${port}/api/transport/ws`, {
        headers: { Authorization: `Bearer ${shortLived.token}` },
      } as never);
      await new Promise<void>((resolve, reject) => {
        expiringWs.addEventListener("open", () => resolve(), { once: true });
        expiringWs.addEventListener("error", () => reject(new Error("WebSocket open failed")), {
          once: true,
        });
      });
      const expiryClosePromise = new Promise<number>((resolve) => {
        expiringWs.addEventListener("close", (event) => resolve(event.code), { once: true });
      });
      await expect(expiryClosePromise).resolves.toBe(4403);

      expect(
        (
          await httpTransportCall(origin, {
            bearerToken: shortLived.token,
            harnessId: hLocal,
            route: SimHarnessContract.endpoints.readWorkspace.route,
            input: { workspaceId: w1 },
          })
        ).status,
      ).toBe(401);

      ownerClientScope.dispose();
      router.dispose();
    } finally {
      internal.emit("close");
      if (httpServer.listening) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
      harnessScope.dispose();
      gatewayScope.dispose();
    }
  });

  it("wires createWebGatewayRouter with Gateway-scoped AccessTokensRpcContract and AccessTokensStateSyncContract handlers", async () => {
    const serverScope = di.Scope.createRoot({ id: "web-gateway-helper" });
    const localHarnessScope = di.Scope.createRoot({ id: "web-harness-local" });
    const ownerClientScope = di.Scope.createRoot({ id: "web-gateway-owner-client" });
    let router: GatewayRouter | undefined;
    try {
      localHarnessScope.provideAll([[transportMod.ServerTransport, transportMod.RootServerTransport]]);
      await localHarnessScope.ready();

      serverScope.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
        accessTokenMod.AccessTokenService,
      ]);
      await serverScope.ready();

      const registry = gatewayMod.createHarnessRegistry();
      registry.register({
        meta: { harnessId: "h-web", name: "Web Local", kind: "local", location: "127.0.0.1" },
        resolveRuntime: async () => localHarnessScope.get(transportMod.ServerTransport),
      });
      registry.setDefault("h-web");

      router = webGateway.createWebGatewayRouter(serverScope, registry);
      await serverScope.ready();

      const ownerPeer: GatewayPeer = {
        surfaceId: "web-owner",
        authority: accessMod.AccessAuthority.full(accessMod.OwnerAccessPrincipal.create()),
      };
      class DirectTransportAdapter extends transportMod.TransportClient {
        override call(route: string, opts?: TransportCallOptions) {
          return router!.clientForPeer(ownerPeer).call(route, opts);
        }
        override stream(route: string, opts?: TransportCallOptions) {
          return router!.clientForPeer(ownerPeer).stream(route, opts);
        }
      }

      ownerClientScope.provideAll([
        [transportMod.TransportClient, DirectTransportAdapter],
        rpcMod.RpcClientService,
        stateSyncMod.StateSyncClientService,
      ]);
      await ownerClientScope.ready();

      let rpc!: RpcClient<typeof AccessTokensRpcContractType>;
      let synced!: ReadonlySyncedArrayClient<AccessTokenSummary>;
      ownerClientScope.setup(() => {
        rpc = di
          .inject(rpcMod.RpcClientService)
          .use(accessTokenContract.AccessTokensRpcContract);
        synced = di
          .inject(stateSyncMod.StateSyncClientService)
          .use(accessTokenContract.AccessTokensStateSyncContract).items;
      });

      const hWebRes = gatewayAccess.HarnessAccessResource.create({ harnessId: "h-web" });
      const wAlphaRes = workspaceAccess.WorkspaceAccessResource.create({
        workspaceId: wid("ws-alpha"),
      });
      const created = await rpc.create({
        name: "Web Gateway Scoped Token",
        grants: [
          accessMod.AccessGrant.create({
            path: [hWebRes, wAlphaRes],
            capabilities: [fsAccess.FsReadCapability.create()],
          }),
        ],
      });
      expect(created.summary.grants[0]!.path).toHaveLength(2);
      expect(created.summary.grants[0]!.path[0]!.equals(hWebRes)).toBe(true);
      expect(created.summary.grants[0]!.path[1]!.equals(wAlphaRes)).toBe(true);
      await expect.poll(() => synced.items.map((item) => item.id)).toEqual([created.summary.id]);

      expect(await rpc.revoke({ id: created.summary.id })).toBe(true);
      await expect.poll(() => synced.items.length).toBe(0);
    } finally {
      ownerClientScope.dispose();
      router?.dispose();
      localHarnessScope.dispose();
      serverScope.dispose();
    }
  });
});
