import {
  AccessAuthority,
  AccessDeniedError,
  AccessPolicyService,
  AllAccessCapabilities,
  hasActiveGrant,
  transportAuthorityField,
} from "@harness/access";
import { AccessStateSyncContract } from "@harness/access/contract";
import { useTransportAccessMiddleware } from "@harness/access/setups";
import { Scope } from "@harness/di";
import { streamStateSyncHost, SyncedValueHost } from "@harness/state-sync";
import {
  dispatchServerCall,
  dispatchServerStream,
  isServerTransport,
  RootServerTransport,
  ServerTransport,
  TransportClient,
  TransportMeta,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import { serializeValue } from "@harness/variants";
import { computed, effectScope, toValue, watch, type MaybeRefOrGetter } from "reactivity";
import { HarnessAccessResource } from "./access.ts";
import { GatewayRpcContract, GatewayStateSyncContract, type HarnessCatalog } from "./contract.ts";
import type { HarnessMetadata, HarnessRegistry } from "./registry.ts";

export {
  GatewayRpcContract,
  GatewayStateSyncContract,
  type HarnessCatalog,
  type HarnessConnectionStatus,
} from "./contract.ts";
export {
  createHarnessRegistry,
  type HarnessMetadata,
  type HarnessRegistration,
  type HarnessRegistry,
} from "./registry.ts";
export {
  createIdempotentArbiter,
  createKeyedQueue,
  type ArbiterResult,
  type IdempotentArbiter,
  type KeyedQueue,
} from "./concurrency.ts";

export interface GatewayPeer {
  readonly surfaceId: string;
  readonly authority: MaybeRefOrGetter<AccessAuthority | null>;
}

export type GatewayTarget =
  | HarnessRegistry
  | ((harnessId?: string, peer?: GatewayPeer) => Promise<ServerTransport | TransportClient>);

export interface GatewayRouterOptions {
  readonly gatewayTransport?: RootServerTransport;
  readonly policy?: AccessPolicyService;
  readonly authorizeRequest?: (peer: GatewayPeer, route: string) => boolean;
  readonly authorizeStream?: (peer: GatewayPeer, route: string) => boolean;
}

export interface GatewayRouter {
  readonly gatewayTransport: RootServerTransport;
  call(
    peer: GatewayPeer,
    harnessId: string | undefined,
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void>;
  stream(
    peer: GatewayPeer,
    harnessId: string | undefined,
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array>;
  clientForPeer(peer: GatewayPeer, harnessId?: string): TransportClient;
  dispose(): void;
}

class GatewayPeerTransportClient extends TransportClient {
  private readonly harnessId: string | undefined;

  constructor(private readonly router: GatewayRouter, private readonly peer: GatewayPeer, harnessId?: string) {
    super();
    this.harnessId = harnessId;
  }

  override call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
    return this.router.call(this.peer, this.harnessId, route, options);
  }

  override stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    return this.router.stream(this.peer, this.harnessId, route, options);
  }
}

function readPeerAuthority(peer: GatewayPeer): AccessAuthority {
  const authority = toValue(peer.authority);
  if (authority === null || authority === undefined) {
    throw new AccessDeniedError("peer access revoked");
  }
  return authority;
}

function buildRequestMeta(
  authority: AccessAuthority,
  override?: TransportMeta,
): TransportMeta {
  const meta = override ? new TransportMeta(override) : new TransportMeta();
  meta.set(transportAuthorityField, authority);
  return meta;
}

function serializeMetaSnapshot(meta: TransportMeta): string {
  return JSON.stringify(TransportMeta.serialize(meta, serializeValue));
}

function serializeAuthoritySnapshot(authority: AccessAuthority): string {
  return JSON.stringify(AccessAuthority.serialize(authority));
}

function projectCatalogForAuthority(
  raw: HarnessCatalog,
  authority: AccessAuthority,
  policy: AccessPolicyService,
): HarnessCatalog {
  const now = Date.now();
  const allAccess = AllAccessCapabilities.create();
  const visibleItems: HarnessMetadata[] = [];
  for (const item of raw.items) {
    const scoped = authority.enterScope(
      HarnessAccessResource.create({ harnessId: item.harnessId }),
    );
    if (!hasActiveGrant(scoped)) continue;
    if (policy.can(scoped, allAccess, undefined, now)) {
      visibleItems.push(item);
    } else {
      visibleItems.push({
        harnessId: item.harnessId,
        name: item.name,
        kind: item.kind,
        ...(item.status !== undefined ? { status: item.status } : {}),
      });
    }
  }
  const defaultHarnessId =
    raw.defaultHarnessId !== undefined &&
    visibleItems.some((item) => item.harnessId === raw.defaultHarnessId)
      ? raw.defaultHarnessId
      : visibleItems[0]?.harnessId;
  return {
    ...(defaultHarnessId !== undefined ? { defaultHarnessId } : {}),
    items: visibleItems,
  };
}

function resolveTargetHarnessForPeer(
  registry: HarnessRegistry | undefined,
  harnessId: string | undefined,
  authority: AccessAuthority,
): { readonly targetId: string | undefined; readonly scoped: AccessAuthority } {
  if (harnessId !== undefined) {
    const scoped = authority.enterScope(HarnessAccessResource.create({ harnessId }));
    if (!hasActiveGrant(scoped)) {
      throw new AccessDeniedError(`no active grant for harness "${harnessId}"`);
    }
    return { targetId: harnessId, scoped };
  }

  if (!registry) {
    if (!hasActiveGrant(authority)) {
      throw new AccessDeniedError("no active grant");
    }
    return { targetId: undefined, scoped: authority };
  }

  const rawDefault = registry.getDefaultId();
  if (rawDefault !== undefined) {
    const defaultScoped = authority.enterScope(
      HarnessAccessResource.create({ harnessId: rawDefault }),
    );
    if (hasActiveGrant(defaultScoped)) {
      return { targetId: rawDefault, scoped: defaultScoped };
    }
  }

  for (const item of registry.list()) {
    const itemScoped = authority.enterScope(
      HarnessAccessResource.create({ harnessId: item.harnessId }),
    );
    if (hasActiveGrant(itemScoped)) {
      return { targetId: item.harnessId, scoped: itemScoped };
    }
  }

  if (registry.list().length === 0 && hasActiveGrant(authority)) {
    return { targetId: undefined, scoped: authority };
  }

  throw new AccessDeniedError("no active grant for any registered harness");
}

export function createGatewayRouter(
  target: GatewayTarget,
  options?: GatewayRouterOptions,
): GatewayRouter {
  const resolveRuntime =
    typeof target === "function"
      ? target
      : (harnessId?: string, peer?: GatewayPeer) => target.resolve(harnessId, peer);
  const registry = typeof target === "function" ? undefined : target;
  const policy = options?.policy ?? new AccessPolicyService();

  const routerScope = effectScope(true);
  const gatewayTransport =
    options?.gatewayTransport ?? routerScope.run(() => new RootServerTransport())!;
  class BorrowedGatewayTransport extends ServerTransport {
    constructor() {
      super(undefined, undefined, false);
      return gatewayTransport;
    }
  }
  class BorrowedGatewayPolicy extends AccessPolicyService {
    constructor() {
      super();
      return policy;
    }
  }
  const gatewayDiScope = Scope.createRoot({ id: "gateway-router" });
  gatewayDiScope.provideAll([
    [ServerTransport, BorrowedGatewayTransport],
    [AccessPolicyService, BorrowedGatewayPolicy],
  ]);
  gatewayDiScope.setup(() => {
    useTransportAccessMiddleware();
    policy.useGuard(
      [
        AccessStateSyncContract.endpoints.authority.readRoute,
        GatewayStateSyncContract.endpoints.catalog.readRoute,
        GatewayRpcContract.endpoints.connectHarness.route,
      ],
      () => true,
    );
  });
  const peerByMeta = new WeakMap<TransportMeta, GatewayPeer>();

  const accessAuthorityRpcRoute = `rpc:state-sync:${AccessStateSyncContract.namespace}.authority`;
  const accessAuthorityStreamRoute = AccessStateSyncContract.endpoints.authority.readRoute;

  routerScope.run(() => {
    if (!gatewayTransport.hasCall(accessAuthorityRpcRoute)) {
      gatewayTransport.useCall(accessAuthorityRpcRoute, () => {
        throw new Error(
          `State-sync path is read-only: /state-sync/${AccessStateSyncContract.namespace}.authority`,
        );
      });
    }
    if (!gatewayTransport.hasStream(accessAuthorityStreamRoute)) {
      gatewayTransport.useStream(
        accessAuthorityStreamRoute,
        async function* (_body, signal, _input, meta) {
          const streamScope = effectScope(true);
          try {
            const host = streamScope.run(
              () =>
                new SyncedValueHost(
                  computed(() => meta.get(transportAuthorityField) ?? AccessAuthority.none()),
                ),
            )!;
            for await (const item of streamStateSyncHost(host, signal)) {
              yield JSON.stringify(item);
            }
          } finally {
            streamScope.stop();
          }
        },
      );
    }

    if (registry) {
      const catalogRpcRoute = `rpc:state-sync:${GatewayStateSyncContract.namespace}.catalog`;
      const catalogStreamRoute = GatewayStateSyncContract.endpoints.catalog.readRoute;
      const connectRoute = GatewayRpcContract.endpoints.connectHarness.route;

      gatewayTransport.useCall(catalogRpcRoute, () => {
        throw new Error("Gateway catalog is read-only");
      });

      gatewayTransport.useCall(connectRoute, async (body, _signal, _input, meta) => {
        const peer = peerByMeta.get(meta);
        const parsedBody = typeof body === "string" ? JSON.parse(body) : body;
        const { harnessId: targetId } =
          GatewayRpcContract.endpoints.connectHarness.input.parse(parsedBody);
        const authority = meta.get(transportAuthorityField) ?? AccessAuthority.none();
        const scoped = authority.enterScope(
          HarnessAccessResource.create({ harnessId: targetId }),
        );
        if (!hasActiveGrant(scoped)) {
          throw new AccessDeniedError(`no active grant for harness "${targetId}"`);
        }
        await registry.resolve(targetId, peer);
        return undefined;
      });

      gatewayTransport.useStream(catalogStreamRoute, async function* (_body, signal, _input, meta) {
        const streamScope = effectScope(true);
        try {
          const host = streamScope.run(
            () =>
              new SyncedValueHost(
                computed(() =>
                  projectCatalogForAuthority(
                    registry.catalog.value,
                    meta.get(transportAuthorityField) ?? AccessAuthority.none(),
                    policy,
                  ),
                ),
              ),
          )!;
          for await (const item of streamStateSyncHost(host, signal)) {
            yield JSON.stringify(item);
          }
        } finally {
          streamScope.stop();
        }
      });
    }
  });

  function assertRequestAllowed(peer: GatewayPeer, route: string): void {
    if (options?.authorizeRequest && !options.authorizeRequest(peer, route)) {
      throw new AccessDeniedError(`operation not permitted for route "${route}"`);
    }
  }

  let disposed = false;

  const router: GatewayRouter = {
    gatewayTransport,

    async call(
      peer: GatewayPeer,
      harnessId: string | undefined,
      route: string,
      callOptions: TransportCallOptions = {},
    ): Promise<TransportPayload | void> {
      if (disposed) throw new Error("GatewayRouter is disposed");
      const authority = readPeerAuthority(peer);
      assertRequestAllowed(peer, route);
      const scope = callOptions.scope ?? [];
      if (harnessId === undefined && scope.length === 0 && gatewayTransport.hasCall(route)) {
        const meta = buildRequestMeta(authority, callOptions.meta);
        peerByMeta.set(meta, peer);
        return await dispatchServerCall(gatewayTransport, route, {
          ...callOptions,
          scope,
          meta,
        });
      }

      const { targetId, scoped } = resolveTargetHarnessForPeer(registry, harnessId, authority);
      const meta = buildRequestMeta(scoped, callOptions.meta);
      const targetRuntime = await resolveRuntime(targetId, peer);
      if (callOptions.signal?.aborted) return undefined;
      if (!isServerTransport(targetRuntime)) {
        return await targetRuntime.call(route, { ...callOptions, scope, meta });
      }
      return await dispatchServerCall(targetRuntime, route, { ...callOptions, scope, meta });
    },

    async *stream(
      peer: GatewayPeer,
      harnessId: string | undefined,
      route: string,
      callOptions: TransportCallOptions = {},
    ): AsyncIterable<string | Uint8Array> {
      if (disposed) throw new Error("GatewayRouter is disposed");
      const initialAuthority = readPeerAuthority(peer);
      if (options?.authorizeStream && !options.authorizeStream(peer, route)) {
        throw new AccessDeniedError(`stream not permitted for route "${route}"`);
      }
      const scope = callOptions.scope ?? [];
      const streamAc = new AbortController();
      const callerSignal = callOptions.signal;
      const onCallerAbort = () => streamAc.abort(callerSignal?.reason);
      if (callerSignal?.aborted) {
        onCallerAbort();
        return;
      }
      callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

      const watchScope = effectScope(true);
      try {
        if (harnessId === undefined && scope.length === 0 && gatewayTransport.hasStream(route)) {
          const meta = buildRequestMeta(initialAuthority, callOptions.meta);
          watchScope.run(() => {
            watch(
              () => toValue(peer.authority),
              (next) => {
                if (next === null) {
                  streamAc.abort(new AccessDeniedError("peer access revoked"));
                } else {
                  meta.set(transportAuthorityField, next);
                }
              },
              { flush: "sync" },
            );
          });
          peerByMeta.set(meta, peer);
          yield* dispatchServerStream(gatewayTransport, route, {
            ...callOptions,
            scope,
            signal: streamAc.signal,
            meta,
          });
          return;
        }

        const { targetId, scoped: initialScoped } = resolveTargetHarnessForPeer(
          registry,
          harnessId,
          initialAuthority,
        );
        const meta = buildRequestMeta(initialScoped, callOptions.meta);
        const targetRuntime = await resolveRuntime(targetId, peer);
        if (streamAc.signal.aborted) return;

        const computeNextScoped = (): AccessAuthority | null => {
          const rawAuth = toValue(peer.authority);
          if (rawAuth === null) return null;
          const nextScoped =
            targetId !== undefined
              ? rawAuth.enterScope(HarnessAccessResource.create({ harnessId: targetId }))
              : rawAuth;
          return hasActiveGrant(nextScoped) ? nextScoped : null;
        };

        if (!isServerTransport(targetRuntime)) {
          const initialSerialized = serializeMetaSnapshot(meta);
          const initialAuthSerialized = serializeAuthoritySnapshot(initialScoped);
          watchScope.run(() => {
            watch(
              () => {
                const nextScoped = computeNextScoped();
                return nextScoped === null ? null : serializeAuthoritySnapshot(nextScoped);
              },
              (nextAuthSerialized) => {
                if (nextAuthSerialized === null) {
                  streamAc.abort(new AccessDeniedError("peer access revoked"));
                } else if (nextAuthSerialized !== initialAuthSerialized) {
                  void initialSerialized;
                  streamAc.abort(new Error("Peer transport metadata changed"));
                }
              },
              { flush: "sync" },
            );
          });
          yield* targetRuntime.stream(route, {
            ...callOptions,
            scope,
            signal: streamAc.signal,
            meta,
          });
          return;
        }

        watchScope.run(() => {
          watch(
            computeNextScoped,
            (nextScoped) => {
              if (nextScoped === null) {
                streamAc.abort(new AccessDeniedError("peer access revoked"));
              } else {
                meta.set(transportAuthorityField, nextScoped);
              }
            },
            { flush: "sync" },
          );
        });
        yield* dispatchServerStream(targetRuntime, route, {
          ...callOptions,
          scope,
          signal: streamAc.signal,
          meta,
        });
      } finally {
        watchScope.stop();
        callerSignal?.removeEventListener("abort", onCallerAbort);
      }
    },

    clientForPeer(peer: GatewayPeer, harnessId?: string): TransportClient {
      return new GatewayPeerTransportClient(router, peer, harnessId);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      gatewayDiScope.dispose();
      routerScope.stop();
    },
  };

  return router;
}
