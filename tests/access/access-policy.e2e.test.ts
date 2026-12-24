import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AccessMod = typeof import("../../packages/access/src/index.ts");
type AccessContractMod = typeof import("../../packages/access/src/contract.ts");
type AccessSetupsMod = typeof import("../../packages/access/src/setups.ts");
type AccessUiMod = typeof import("../../packages/access/src/ui/index.ts");
type DiMod = typeof import("../../packages/di/src/index.ts");
type GatewayMod = typeof import("../../packages/gateway/src/index.ts");
type GatewayAccessMod = typeof import("../../packages/gateway/src/access.ts");
type GatewayUiMod = typeof import("../../packages/gateway/src/ui/index.ts");
type FsMod = typeof import("../../packages/fs/src/index.ts");
type FsAccessMod = typeof import("../../packages/fs/src/access.ts");
type RpcMod = typeof import("../../packages/rpc/src/index.ts");
type DigestAccessMod = typeof import("../../packages/session-digest/src/access.ts");
type DigestMod = typeof import("../../packages/session-digest/src/index.ts");
type DigestSetupsMod = typeof import("../../packages/session-digest/src/setups.ts");
type DigestTypesMod = typeof import("../../packages/session-digest/src/types.ts");
type SessionAccessMod = typeof import("../../packages/session-manager/src/access.ts");
type SqliteMod = typeof import("../../packages/sqlite/src/index.ts");
type StateSyncMod = typeof import("../../packages/state-sync/src/index.ts");
type SubagentTypesMod = typeof import("../../packages/subagent/src/types.ts");
type DirectMod = typeof import("../../packages/transport-direct/src/index.ts");
type TransportMod = typeof import("../../packages/transport/src/index.ts");
type InteractionMod = typeof import("../../packages/user-interaction/src/index.ts");
type VariantsMod = typeof import("../../packages/variants/src/index.ts");
type WorkspaceAccessMod = typeof import("../../packages/workspace-catalog/src/access.ts");
type ReactivityMod = typeof import("reactivity");
type SessionId = import("../../packages/session-manager/src/types.ts").SessionId;
type WorkspaceId = import("../../packages/workspace-catalog/src/types.ts").WorkspaceId;
type HarnessId = import("../../packages/harness-identity/src/types.ts").HarnessId;
type AccessAuthority = import("../../packages/access/src/index.ts").AccessAuthority;
type AccessGrant = import("../../packages/access/src/index.ts").AccessGrant;
type AccessPrincipal = import("../../packages/access/src/index.ts").AccessPrincipal;
type AccessResource = import("../../packages/access/src/index.ts").AccessResource;
type SerializedVariant = import("../../packages/variants/src/index.ts").SerializedVariant;

let modules: HarnessModules;
let access: AccessMod;
let accessContract: AccessContractMod;
let accessSetups: AccessSetupsMod;
let accessUi: AccessUiMod;
let di: DiMod;
let gatewayMod: GatewayMod;
let gatewayAccess: GatewayAccessMod;
let gatewayUi: GatewayUiMod;
let fs: FsMod;
let fsAccess: FsAccessMod;
let rpcMod: RpcMod;
let digestAccess: DigestAccessMod;
let digestMod: DigestMod;
let digestSetups: DigestSetupsMod;
let digestTypes: DigestTypesMod;
let sessionAccess: SessionAccessMod;
let sqlite: SqliteMod;
let stateSync: StateSyncMod;
let subagentTypes: SubagentTypesMod;
let direct: DirectMod;
let transport: TransportMod;
let interaction: InteractionMod;
let variants: VariantsMod;
let workspaceAccess: WorkspaceAccessMod;
let reactivity: ReactivityMod;
let TestAccessPrincipal: new () => AccessPrincipal & { readonly id: string };

beforeAll(async () => {
  modules = await createHarnessModules();
  [
    access,
    accessContract,
    accessSetups,
    accessUi,
    di,
    gatewayMod,
    gatewayAccess,
    gatewayUi,
    fs,
    fsAccess,
    rpcMod,
    digestAccess,
    digestMod,
    digestSetups,
    digestTypes,
    sessionAccess,
    sqlite,
    stateSync,
    subagentTypes,
    direct,
    transport,
    interaction,
    variants,
    workspaceAccess,
    reactivity,
  ] = await Promise.all([
    modules.load<AccessMod>("/packages/access/src/index.ts"),
    modules.load<AccessContractMod>("/packages/access/src/contract.ts"),
    modules.load<AccessSetupsMod>("/packages/access/src/setups.ts"),
    modules.load<AccessUiMod>("/packages/access/src/ui/index.ts"),
    modules.load<DiMod>("/packages/di/src/index.ts"),
    modules.load<GatewayMod>("/packages/gateway/src/index.ts"),
    modules.load<GatewayAccessMod>("/packages/gateway/src/access.ts"),
    modules.load<GatewayUiMod>("/packages/gateway/src/ui/index.ts"),
    modules.load<FsMod>("/packages/fs/src/index.ts"),
    modules.load<FsAccessMod>("/packages/fs/src/access.ts"),
    modules.load<RpcMod>("/packages/rpc/src/index.ts"),
    modules.load<DigestAccessMod>("/packages/session-digest/src/access.ts"),
    modules.load<DigestMod>("/packages/session-digest/src/index.ts"),
    modules.load<DigestSetupsMod>("/packages/session-digest/src/setups.ts"),
    modules.load<DigestTypesMod>("/packages/session-digest/src/types.ts"),
    modules.load<SessionAccessMod>("/packages/session-manager/src/access.ts"),
    modules.load<SqliteMod>("/packages/sqlite/src/index.ts"),
    modules.load<StateSyncMod>("/packages/state-sync/src/index.ts"),
    modules.load<SubagentTypesMod>("/packages/subagent/src/types.ts"),
    modules.load<DirectMod>("/packages/transport-direct/src/index.ts"),
    modules.load<TransportMod>("/packages/transport/src/index.ts"),
    modules.load<InteractionMod>("/packages/user-interaction/src/index.ts"),
    modules.load<VariantsMod>("/packages/variants/src/index.ts"),
    modules.load<WorkspaceAccessMod>("/packages/workspace-catalog/src/access.ts"),
    modules.load<ReactivityMod>("reactivity"),
  ]);
  @variants.variant("test:access:principal")
  class Principal extends access.AccessPrincipal {
    declare readonly id: string;
  }
  TestAccessPrincipal = Principal;
});

afterAll(async () => {
  await modules.close();
});

const testPrincipal = (id: string) =>
  (TestAccessPrincipal as unknown as { create(props: { id: string }): AccessPrincipal }).create({ id });
const owner = () => access.OwnerAccessPrincipal.create();
const sid = (id: string) => id as SessionId;
const wid = (id: string) => id as WorkspaceId;
const session = (id: string) => sessionAccess.SessionAccessResource.create({ sessionId: sid(id) });
const workspace = (id: string) => workspaceAccess.WorkspaceAccessResource.create({ workspaceId: wid(id) });
const harness = (id: string) => gatewayAccess.HarnessAccessResource.create({ harnessId: id });
const fsPath = (sub = "") => {
  const root = fs.OsFsPath.create({ harnessId: "h1" as HarnessId, path: "/repo" });
  return fsAccess.FsAccessResource.create({ path: sub === "" ? root : root.join(sub) });
};
const grant = (
  path: readonly AccessResource[],
  capabilities: AccessGrant["capabilities"],
  constraints?: AccessGrant["constraints"],
) => access.AccessGrant.create({ path, capabilities, ...(constraints ? { constraints } : {}) });
const authority = (grants: readonly AccessGrant[], principal: AccessPrincipal = owner()) =>
  access.AccessAuthority.create({ principal, grants });

describe("AccessPolicyService", () => {
  it("evaluates can() across capability implication, structural parents, SelfOnly and ExpiresAt", () => {
    const policy = new access.AccessPolicyService();
    const full = access.AccessAuthority.full(owner());
    expect(policy.can(full, sessionAccess.SessionManageCapability.create(), session("s1"))).toBe(true);
    expect(policy.can(access.AccessAuthority.none(), sessionAccess.SessionReadCapability.create())).toBe(false);

    const collaborator = authority([grant([session("s1")], [sessionAccess.SessionPromptCapability.create()])]);
    expect(policy.can(collaborator, sessionAccess.SessionReadCapability.create(), session("s1"))).toBe(true);
    expect(policy.can(collaborator, sessionAccess.SessionPromptCapability.create(), session("s1"))).toBe(true);
    expect(policy.can(collaborator, sessionAccess.SessionControlCapability.create(), session("s1"))).toBe(false);
    expect(policy.can(collaborator, sessionAccess.SessionReadCapability.create(), session("s2"))).toBe(false);
    expect(policy.can(collaborator, sessionAccess.SessionReadCapability.create())).toBe(false);
    expect(sessionAccess.SessionManageCapability.create().implies(sessionAccess.SessionCreateCapability.create())).toBe(false);
    expect(fsAccess.FsWriteCapability.create().implies(fsAccess.FsReadCapability.create())).toBe(true);
    expect(fsAccess.FsWriteCapability.create().implies(sessionAccess.SessionReadCapability.create())).toBe(false);

    const subdir = authority([grant([fsPath("a")], [fsAccess.FsReadCapability.create()])]);
    expect(policy.can(subdir, fsAccess.FsReadCapability.create(), fsPath("a/b/c"))).toBe(true);
    expect(policy.can(subdir, fsAccess.FsReadCapability.create(), fsPath(""))).toBe(false);
    expect(policy.can(subdir, fsAccess.FsReadCapability.create(), workspace("w1"))).toBe(false);
    expect(policy.can(subdir, fsAccess.FsWriteCapability.create(), fsPath("a/b"))).toBe(false);
    expect(fsPath("a/b").parents()[0]!.equals(fsPath("a"))).toBe(true);
    const rootFsRes = fsAccess.FsAccessResource.create({
      path: fs.OsFsPath.create({ harnessId: "h1" as HarnessId, path: "/" }),
    });
    expect(fsPath("").parents()[0]!.equals(rootFsRes)).toBe(true);
    expect(rootFsRes.parents()).toEqual([]);

    const selfOnly = authority([
      grant([fsPath("a")], [fsAccess.FsReadCapability.create()], [access.SelfOnlyAccessConstraint.create()]),
    ]);
    expect(policy.can(selfOnly, fsAccess.FsReadCapability.create(), fsPath("a"))).toBe(true);
    expect(policy.can(selfOnly, fsAccess.FsReadCapability.create(), fsPath("a/b"))).toBe(false);

    const now = Date.now();
    const expiring = authority([
      grant(
        [session("s1")],
        [sessionAccess.SessionReadCapability.create()],
        [access.ExpiresAtAccessConstraint.create({ expiresAt: now + 1_000 })],
      ),
    ]);
    expect(policy.can(expiring, sessionAccess.SessionReadCapability.create(), session("s1"), now)).toBe(true);
    expect(policy.can(expiring, sessionAccess.SessionReadCapability.create(), session("s1"), now + 1_000)).toBe(false);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      expect(access.hasActiveGrant(expiring)).toBe(true);
      vi.setSystemTime(now + 2_000);
      expect(access.hasActiveGrant(expiring)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed on fallback variants and unverified external constraints", () => {
    const policy = new access.AccessPolicyService();
    const unknownCapability = variants.ExtensibleVariants.deserialize({
      $variants: ["core:access:capability", "test:access:unknown-capability"],
    } as SerializedVariant) as InstanceType<AccessMod["AllAccessCapabilities"]>;
    expect(variants.ExtensibleVariants.isFallback(unknownCapability)).toBe(true);
    expect(policy.can(authority([grant([], [unknownCapability])]), sessionAccess.SessionReadCapability.create())).toBe(false);

    const unknownConstraint = variants.ExtensibleVariants.deserialize({
      $variants: ["core:access:constraint", "test:access:unknown-constraint"],
    } as SerializedVariant) as InstanceType<AccessMod["SelfOnlyAccessConstraint"]>;
    const constrained = authority([grant([], [access.AllAccessCapabilities.create()], [unknownConstraint])]);
    expect(policy.can(constrained, sessionAccess.SessionReadCapability.create())).toBe(false);
    expect(access.hasActiveGrant(constrained)).toBe(false);
    expect(constrained.enterScope(harness("h1")).grants).toEqual([]);

    const creatorOnly = authority([
      grant([], [sessionAccess.SessionReadCapability.create()], [sessionAccess.SessionCreatorAccessConstraint.create()]),
    ]);
    expect(policy.can(creatorOnly, sessionAccess.SessionReadCapability.create(), session("s1"))).toBe(false);
    expect(new access.AccessDeniedError("nope").message).toBe("Forbidden: nope");
    expect(access.AccessDeniedError.is(new Error("Forbidden: remote"))).toBe(true);
  });

  it("peels cross-layer paths with enterScope while preserving SelfOnly and dropping foreign grants", () => {
    const policy = new access.AccessPolicyService();
    const scoped = authority([
      grant([], [fsAccess.FsReadCapability.create()], [access.SelfOnlyAccessConstraint.create()]),
      grant([], [sessionAccess.SessionCreateCapability.create()]),
      grant([harness("h1"), session("s1")], [sessionAccess.SessionReadCapability.create()]),
      grant([harness("h1")], [fsAccess.FsReadCapability.create()], [access.SelfOnlyAccessConstraint.create()]),
      grant([harness("h2")], [access.AllAccessCapabilities.create()]),
    ]);
    const inH1 = scoped.enterScope(harness("h1"));
    expect(inH1.grants).toHaveLength(3);
    expect(policy.can(inH1, sessionAccess.SessionCreateCapability.create())).toBe(true);
    expect(policy.can(inH1, sessionAccess.SessionReadCapability.create(), session("s1"))).toBe(true);
    expect(policy.can(inH1, fsAccess.FsReadCapability.create())).toBe(true);
    expect(policy.can(inH1, fsAccess.FsReadCapability.create(), workspace("w1"))).toBe(false);
    expect(policy.can(inH1, access.AllAccessCapabilities.create())).toBe(false);
    expect(access.hasActiveGrant(authority([grant([harness("h2")], [access.AllAccessCapabilities.create()])]).enterScope(harness("h1")))).toBe(false);
    expect(policy.can(scoped.enterScope(harness("h2")), access.AllAccessCapabilities.create())).toBe(true);
  });

  it("covers() enforces monotonic attenuation across paths, capabilities and constraints", () => {
    const policy = new access.AccessPolicyService();
    const now = Date.now();
    const full = access.AccessAuthority.full(owner());
    expect(policy.covers(full, [grant([harness("h1"), session("s1")], [sessionAccess.SessionManageCapability.create()])])).toBe(true);

    const reader = authority([grant([fsPath("a")], [fsAccess.FsReadCapability.create()])]);
    expect(policy.covers(reader, [grant([fsPath("a/b")], [fsAccess.FsReadCapability.create()])])).toBe(true);
    expect(policy.covers(reader, [grant([fsPath("a/b")], [fsAccess.FsWriteCapability.create()])])).toBe(false);
    expect(policy.covers(reader, [grant([workspace("w1")], [fsAccess.FsReadCapability.create()])])).toBe(false);

    const expiring = authority([
      grant([], [sessionAccess.SessionReadCapability.create()], [access.ExpiresAtAccessConstraint.create({ expiresAt: now + 10_000 })]),
    ]);
    const req = (expiresAt?: number) =>
      grant(
        [session("s1")],
        [sessionAccess.SessionReadCapability.create()],
        expiresAt === undefined ? undefined : [access.ExpiresAtAccessConstraint.create({ expiresAt })],
      );
    expect(policy.covers(expiring, [req(now + 5_000)], now)).toBe(true);
    expect(policy.covers(expiring, [req(now + 20_000)], now)).toBe(false);
    expect(policy.covers(expiring, [req()], now)).toBe(false);
    expect(policy.covers(expiring, [req(now + 5_000)], now + 20_000)).toBe(false);

    const selfOnly = authority([
      grant([fsPath("a")], [fsAccess.FsReadCapability.create()], [access.SelfOnlyAccessConstraint.create()]),
    ]);
    expect(policy.covers(selfOnly, [grant([fsPath("a/b")], [fsAccess.FsReadCapability.create()])])).toBe(false);
    expect(
      policy.covers(selfOnly, [grant([fsPath("a")], [fsAccess.FsReadCapability.create()], [access.SelfOnlyAccessConstraint.create()])]),
    ).toBe(true);

    const creatorGrant = (path: readonly access.AccessResource[]) =>
      grant(path, [sessionAccess.SessionManageCapability.create()], [sessionAccess.SessionCreatorAccessConstraint.create()]);
    const ciToken = authority([creatorGrant([])], testPrincipal("ci-a"));
    expect(policy.covers(ciToken, [creatorGrant([])])).toBe(false);
    expect(policy.covers(full, [creatorGrant([])])).toBe(true);

    const h1Only = authority([grant([harness("h1"), workspace("w1")], [fsAccess.FsWriteCapability.create()])]);
    expect(policy.covers(h1Only, [grant([harness("h1"), workspace("w1")], [fsAccess.FsReadCapability.create()])])).toBe(true);
    expect(policy.covers(h1Only, [grant([harness("h2"), workspace("w1")], [fsAccess.FsReadCapability.create()])])).toBe(false);
  });

  it("resolves SessionCreatorAccessConstraint, SubagentOrigin parent inheritance, and Session -> Workspace parents via useSessionAccessHooks", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        access.AccessPolicyService,
        digestMod.SessionDigestStore,
      ]);
      await scope.ready();
      scope.setup(() => digestSetups.useSessionAccessHooks());
      await scope.ready();
      const policy = scope.get(access.AccessPolicyService);
      const digests = scope.get(digestMod.SessionDigestStore);
      const alice = testPrincipal("alice");
      const bob = testPrincipal("bob");
      digests.get(sid("s1")).set(digestTypes.sessionWorkspaceIdField, wid("w1")).set(digestAccess.sessionCreatorPrincipalField, alice);
      digests.get(sid("s2")).set(digestTypes.sessionWorkspaceIdField, wid("w1")).set(digestAccess.sessionCreatorPrincipalField, bob);
      digests.get(sid("s3")).set(digestTypes.sessionWorkspaceIdField, wid("w2")).set(digestAccess.sessionCreatorPrincipalField, alice);

      const ciToken = authority(
        [grant([workspace("w1")], [sessionAccess.SessionManageCapability.create()], [sessionAccess.SessionCreatorAccessConstraint.create()])],
        alice,
      );
      expect(policy.can(ciToken, sessionAccess.SessionManageCapability.create(), session("s1"))).toBe(true);
      expect(policy.can(ciToken, sessionAccess.SessionReadCapability.create(), session("s2"))).toBe(false);
      expect(policy.can(ciToken, sessionAccess.SessionReadCapability.create(), session("s3"))).toBe(false);

      const workspaceViewer = authority([grant([workspace("w1")], [sessionAccess.SessionReadCapability.create()])]);
      expect(policy.can(workspaceViewer, sessionAccess.SessionReadCapability.create(), session("s2"))).toBe(true);
      expect(policy.can(workspaceViewer, sessionAccess.SessionReadCapability.create(), session("s3"))).toBe(false);

      const anonymous = authority(ciToken.grants, access.AnonymousAccessPrincipal.create());
      expect(policy.can(anonymous, sessionAccess.SessionReadCapability.create(), session("s1"))).toBe(false);

      expect(digestTypes.SessionOrigin.create().inheritsParentAccess()).toBe(false);
      expect(subagentTypes.SubagentOrigin.create({ name: "agent-1" }).inheritsParentAccess()).toBe(true);
      expect(interaction.ApprovalInteraction.create({ questions: [] })).toBeInstanceOf(interaction.UserInputInteraction);
    } finally {
      scope.dispose();
    }
  });
});

describe("useTransportAccessMiddleware", () => {
  it("default-denies unregistered routes, binds guards per (ServerTransport, route) with optionalInject(AccessScope), and re-checks streams live", async () => {
    const contract = rpcMod.defineRpcContract("pr3a-probe", {
      admin: rpcMod.rpc.call(z.void(), z.string()),
      read: rpcMod.rpc.call(z.void(), z.string()),
    });
    const serverScope = di.Scope.createRoot();
    try {
      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        access.AccessPolicyService,
        rpcMod.RpcServerService,
        stateSync.StateSyncServerService,
      ]);
      await serverScope.ready();
      const rootTransport = serverScope.get(transport.ServerTransport);
      serverScope.setup(() => {
        accessSetups.useTransportAccessMiddleware();
        accessSetups.useAccessStateSyncHandlers();
        di.inject(rpcMod.RpcServerService).useHandlers(contract, {
          admin: () => "root-admin",
          read: () => "root-read",
        });
      });
      await serverScope.ready();

      const sessionScopes = ["s1", "s2"].map((id) => {
        const child = serverScope.createChild({ id: `session:${id}` });
        child.provideAll([
          [transport.ServerTransport, rootTransport.childScope(id)],
          di.createDescriptor(
            access.AccessScope,
            sessionAccess.SessionAccessResource.create({ sessionId: sid(id) }),
          ),
        ]);
        child.setup(() => {
          const resource = di.optionalInject(access.AccessScope)?.resource;
          expect(resource).toBeInstanceOf(sessionAccess.SessionAccessResource);
          expect((resource as InstanceType<SessionAccessMod["SessionAccessResource"]>).sessionId).toBe(id);
          const policy = di.inject(access.AccessPolicyService);
          policy.useGuard(contract.endpoints.read.route, (a) => a.can(sessionAccess.SessionReadCapability.create()));
          di.inject(rpcMod.RpcServerService).useHandlers(contract, {
            admin: () => `${id}-admin`,
            read: () => `${id}-read`,
          });
        });
        return child;
      });
      await Promise.all(sessionScopes.map((s) => s.ready()));

      const viewerMeta = new transport.TransportMeta().set(
        access.transportAuthorityField,
        authority([grant([session("s1")], [sessionAccess.SessionReadCapability.create()])]),
      );
      const ownerMeta = new transport.TransportMeta().set(access.transportAuthorityField, access.AccessAuthority.full(owner()));
      const call = (route: string, scope: readonly string[], meta: InstanceType<TransportMod["TransportMeta"]>) =>
        transport.dispatchServerCall(rootTransport, route, { scope, meta });

      await expect(call(contract.endpoints.admin.route, [], ownerMeta)).resolves.toBe(JSON.stringify("root-admin"));
      await expect(call(contract.endpoints.admin.route, [], viewerMeta)).rejects.toThrow("Forbidden:");
      await expect(call(contract.endpoints.read.route, [], viewerMeta)).rejects.toThrow("Forbidden:");
      await expect(call(contract.endpoints.read.route, ["s1"], viewerMeta)).resolves.toBe(JSON.stringify("s1-read"));
      await expect(call(contract.endpoints.read.route, ["s2"], viewerMeta)).rejects.toThrow("Forbidden:");
      await expect(call(contract.endpoints.admin.route, ["s1"], viewerMeta)).rejects.toThrow("Forbidden:");
      await expect(call(contract.endpoints.read.route, ["missing"], viewerMeta)).rejects.toThrow("Forbidden:");
      await expect(call(contract.endpoints.read.route, ["s2"], new transport.TransportMeta())).rejects.toThrow("Forbidden:");
      await expect(call(contract.endpoints.read.route, ["s2"], ownerMeta)).resolves.toBe(JSON.stringify("s2-read"));

      const liveMeta = new transport.TransportMeta().set(
        access.transportAuthorityField,
        authority([grant([session("s1")], [sessionAccess.SessionReadCapability.create()])]),
      );
      const clientScope = di.Scope.createRoot();
      try {
        clientScope.provideAll([
          [transport.TransportClient, di.createDescriptor(direct.DirectTransportClient, rootTransport, liveMeta)],
          stateSync.StateSyncClientService,
          accessUi.UiAccessService,
        ]);
        await clientScope.ready();
        const uiAccess = clientScope.get(accessUi.UiAccessService);
        const sync = clientScope.run(() =>
          clientScope.get(stateSync.StateSyncClientService).use(accessContract.AccessStateSyncContract),
        )!;
        await expect.poll(() => sync.authority.synced).toBe(true);
        expect(uiAccess.can(sessionAccess.SessionReadCapability.create(), session("s1"))).toBe(true);
        expect(uiAccess.can(sessionAccess.SessionPromptCapability.create(), session("s1"))).toBe(false);

        liveMeta.set(
          access.transportAuthorityField,
          authority([grant([session("s1")], [sessionAccess.SessionControlCapability.create()])]),
        );
        await expect.poll(() => uiAccess.can(sessionAccess.SessionPromptCapability.create(), session("s1"))).toBe(true);
      } finally {
        clientScope.dispose();
      }
    } finally {
      serverScope.dispose();
    }
  });
});

describe("UiAccessService", () => {
  it("seeds from UiGatewayTransport.readyAuthority, enters harness scopes via UiGatewayService.scope(), and reruns DI setups reactively", async () => {
    const ready = reactivity.shallowRef<AccessAuthority | undefined>(undefined);
    const dummyServer = new transport.RootServerTransport();
    class StubGatewayTransport extends gatewayUi.UiGatewayTransport {
      override readonly connected = true;
      override readonly readyAuthority = ready;
      override forHarness(): InstanceType<TransportMod["TransportClient"]> {
        return new direct.DirectTransportClient(dummyServer);
      }
    }
    const rootScope = di.Scope.createRoot();
    try {
      rootScope.provideAll([
        [transport.TransportClient, di.createDescriptor(direct.DirectTransportClient, dummyServer)],
        [gatewayUi.UiGatewayTransport, StubGatewayTransport],
        rpcMod.RpcClientService,
        stateSync.StateSyncClientService,
        di.createDescriptor(accessUi.UiAccessService, {
          initialAuthority: () =>
            reactivity.toValue(rootScope.get(gatewayUi.UiGatewayTransport).readyAuthority),
        }),
        gatewayUi.UiGatewayService,
      ]);
      await rootScope.ready();
      const uiAccess = rootScope.get(accessUi.UiAccessService);
      const gateway = rootScope.get(gatewayUi.UiGatewayService);
      const canPrompt = reactivity.computed(() =>
        uiAccess.can(sessionAccess.SessionPromptCapability.create(), session("s1")),
      );
      expect(canPrompt.value).toBe(false);

      const harnessScope = gateway.scope("h1");
      await harnessScope.ready();
      expect(harnessScope.get(access.AccessScope).resource).toEqual(harness("h1"));
      const harnessAccess = harnessScope.get(accessUi.UiAccessService);

      let setupRuns = 0;
      const observed: boolean[] = [];
      harnessScope.setup(() => {
        setupRuns += 1;
        observed.push(harnessAccess.can(sessionAccess.SessionControlCapability.create(), session("s1")));
      });
      await harnessScope.ready();
      expect(observed).toEqual([false]);

      ready.value = authority([
        grant([], [fsAccess.FsReadCapability.create()]),
        grant([harness("h1"), session("s1")], [sessionAccess.SessionControlCapability.create()]),
      ]);
      expect(canPrompt.value).toBe(false);
      expect(uiAccess.can(fsAccess.FsReadCapability.create())).toBe(true);
      await expect.poll(() => observed.at(-1)).toBe(true);
      expect(harnessAccess.can(sessionAccess.SessionPromptCapability.create(), session("s1"))).toBe(true);
      expect(harnessAccess.can(sessionAccess.SessionReadCapability.create(), session("s2"))).toBe(false);
      expect(setupRuns).toBeGreaterThanOrEqual(2);

      ready.value = access.AccessAuthority.full(owner());
      await expect.poll(() => canPrompt.value).toBe(true);
    } finally {
      rootScope.dispose();
    }
  });

  it("filters and redacts Gateway catalog and allows capability-driven lazy SSH harness resolution", async () => {
    const hLocalScope = di.Scope.createRoot();
    const hSshScope = di.Scope.createRoot();
    hLocalScope.provideAll([[transport.ServerTransport, transport.RootServerTransport]]);
    hSshScope.provideAll([[transport.ServerTransport, transport.RootServerTransport]]);
    await Promise.all([hLocalScope.ready(), hSshScope.ready()]);

    let sshConnectCount = 0;
    const registry = gatewayMod.createHarnessRegistry();
    registry.register({
      meta: { harnessId: "h-local", name: "Local", kind: "local", location: "macbook.local" },
      resolveRuntime: async () => hLocalScope.get(transport.ServerTransport),
    });
    registry.register({
      meta: {
        harnessId: "h-ssh",
        name: "Remote GPU",
        kind: "ssh",
        location: "root@10.0.0.9",
        status: "error",
        error: "ssh: private key /Users/user/.ssh/id_ed25519 failed",
      },
      resolveRuntime: async () => {
        sshConnectCount += 1;
        return hSshScope.get(transport.ServerTransport);
      },
    });
    registry.setDefault("h-local");

    const router = gatewayMod.createGatewayRouter(registry);
    const guestPeer = {
      surfaceId: "guest-1",
      authority: authority([
        grant([harness("h-ssh"), session("s-remote")], [sessionAccess.SessionReadCapability.create()]),
      ]),
    };
    const ownerPeer = {
      surfaceId: "owner-1",
      authority: access.AccessAuthority.full(owner()),
    };

    class GuestAdapter extends transport.TransportClient {
      private readonly inner = router.clientForPeer(guestPeer);
      override call(route: string, opts?: import("../../packages/transport/src/index.ts").TransportCallOptions) {
        return this.inner.call(route, opts);
      }
      override stream(route: string, opts?: import("../../packages/transport/src/index.ts").TransportCallOptions) {
        return this.inner.stream(route, opts);
      }
    }
    class OwnerAdapter extends transport.TransportClient {
      private readonly inner = router.clientForPeer(ownerPeer);
      override call(route: string, opts?: import("../../packages/transport/src/index.ts").TransportCallOptions) {
        return this.inner.call(route, opts);
      }
      override stream(route: string, opts?: import("../../packages/transport/src/index.ts").TransportCallOptions) {
        return this.inner.stream(route, opts);
      }
    }

    const guestClientScope = di.Scope.createRoot();
    const ownerClientScope = di.Scope.createRoot();
    try {
      guestClientScope.provideAll([
        [transport.TransportClient, GuestAdapter],
        rpcMod.RpcClientService,
        stateSync.StateSyncClientService,
      ]);
      ownerClientScope.provideAll([
        [transport.TransportClient, OwnerAdapter],
        stateSync.StateSyncClientService,
      ]);
      await Promise.all([guestClientScope.ready(), ownerClientScope.ready()]);

      const guestCatalog = guestClientScope.run(() =>
        guestClientScope.get(stateSync.StateSyncClientService).use(gatewayMod.GatewayStateSyncContract),
      )!;
      const ownerCatalog = ownerClientScope.run(() =>
        ownerClientScope.get(stateSync.StateSyncClientService).use(gatewayMod.GatewayStateSyncContract),
      )!;

      await expect.poll(() => guestCatalog.catalog.synced).toBe(true);
      await expect.poll(() => ownerCatalog.catalog.synced).toBe(true);

      expect(guestCatalog.catalog.value).toEqual({
        defaultHarnessId: "h-ssh",
        items: [{ harnessId: "h-ssh", name: "Remote GPU", kind: "ssh", status: "error" }],
      });
      expect(ownerCatalog.catalog.value?.items.find((i) => i.harnessId === "h-ssh")?.location).toBe(
        "root@10.0.0.9",
      );

      const guestGwRpc = guestClientScope.run(() =>
        guestClientScope.get(rpcMod.RpcClientService).use(gatewayMod.GatewayRpcContract),
      )!;
      await expect(guestGwRpc.connectHarness({ harnessId: "h-local" })).rejects.toThrow("Forbidden:");
      await expect(guestGwRpc.connectHarness({ harnessId: "h-ssh" })).resolves.toBeUndefined();
      expect(sshConnectCount).toBe(1);
    } finally {
      guestClientScope.dispose();
      ownerClientScope.dispose();
      router.dispose();
      hLocalScope.dispose();
      hSshScope.dispose();
    }
  });
});
