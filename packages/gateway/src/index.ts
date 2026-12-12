import type { IncomingMessage, Server as HttpServer } from "node:http";
import { streamStateSyncHost, SyncedValueHost } from "@harness/state-sync";
import {
  dispatchServerCall,
  dispatchServerStream,
  isServerTransport,
  type ServerTransport,
  type TransportClient,
} from "@harness/transport";
import { WebTransportServer, type WebTransportPeer } from "@harness/transport-web/server";
import { effectScope } from "reactivity";
import { GatewayRpcContract, GatewayStateSyncContract } from "./contract.ts";
import type { HarnessRegistry } from "./registry.ts";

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

export {
  createBasicAuthAuthenticator,
  createCookieAuthenticator,
  createPasswordAuthHandler,
  createTokenAuthenticator,
  type BasicAuthAuthenticatorOptions,
  type CookieAuthenticatorOptions,
  type PasswordAuthHandler,
  type PasswordAuthHandlerOptions,
  type TokenAuthenticatorOptions,
  type TokenEntry,
} from "./authenticators.ts";

export type SurfaceRole = "owner" | "observer";

export interface GatewayPeer {
  readonly surfaceId: string;
  readonly role: SurfaceRole;
}

// Extensible interface: external implementations can provide and compose custom HTTP/WS authentication strategies.
export interface GatewayAuthenticator {
  authenticate(req: IncomingMessage): Promise<GatewayPeer | null> | GatewayPeer | null;
}

export interface AttachGatewayOptions {
  readonly path?: string;
  readonly authorizeRequest?: (peer: GatewayPeer, route: string) => boolean;
  readonly authorizeStream?: (peer: GatewayPeer, path: string) => boolean;
  readonly authenticators?: readonly GatewayAuthenticator[];
}

export type GatewayTarget =
  | HarnessRegistry
  | ((harnessId?: string, peer?: GatewayPeer) => Promise<ServerTransport | TransportClient>);

type AuthenticatedGatewayPeer = WebTransportPeer & GatewayPeer;

export function attachGateway(
  httpServer: HttpServer,
  target: GatewayTarget,
  options?: AttachGatewayOptions,
): void {
  const resolveRuntime =
    typeof target === "function"
      ? target
      : (harnessId?: string, peer?: GatewayPeer) => target.resolve(harnessId, peer);
  const registry = typeof target === "function" ? undefined : target;
  const catalogScope = registry ? effectScope(true) : undefined;
  const catalogHost = registry && catalogScope?.run(() => new SyncedValueHost(registry.catalog));
  if (catalogScope) httpServer.once("close", () => catalogScope.stop());

  const catalogRpcRoute = `rpc:state-sync:${GatewayStateSyncContract.namespace}.catalog`;
  const catalogStreamRoute = `stream:state-sync:${GatewayStateSyncContract.namespace}.catalog`;
  const connectRoute = `rpc:${GatewayRpcContract.namespace}.connectHarness`;

  function isRequestAllowed(peer: GatewayPeer, route: string): boolean {
    return options?.authorizeRequest
      ? options.authorizeRequest(peer, route)
      : !(peer.role === "observer" && route.startsWith("rpc:state-sync:"));
  }

  async function authenticate(req: IncomingMessage): Promise<AuthenticatedGatewayPeer | undefined> {
    try {
      for (const auth of options?.authenticators ?? []) {
        const result = await auth.authenticate(req);
        if (result) {
          return { ...result, peerId: result.surfaceId };
        }
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  new WebTransportServer<AuthenticatedGatewayPeer>({
    httpServer,
    path: options?.path,
    authenticate,
    onReadyPayload: (peer) => ({ surfaceId: peer.surfaceId, role: peer.role }),
    async handleCall({ peer, harnessId, scope, route, body, input, signal }) {
      if (!isRequestAllowed(peer, route)) {
        throw new Error("Forbidden: observer role cannot perform this operation");
      }
      if (catalogHost && route === catalogRpcRoute && !scope.length) {
        throw new Error("Gateway catalog is read-only");
      }
      if (registry && route === connectRoute && !scope.length) {
        if (peer.role === "observer" && !options?.authorizeRequest) {
          throw new Error("Forbidden: observer role cannot perform this operation");
        }
        const parsedBody = typeof body === "string" ? JSON.parse(body) : body;
        const { harnessId: targetId } = GatewayRpcContract.endpoints.connectHarness.input.parse(parsedBody);
        await registry.resolve(targetId, peer);
        return undefined;
      }
      const targetRuntime = await resolveRuntime(harnessId, peer);
      if (signal.aborted) return undefined;
      if (!isServerTransport(targetRuntime)) {
        return await (targetRuntime as TransportClient).call(route, { scope, body, input, signal });
      }
      return await dispatchServerCall(targetRuntime, route, { scope, body, input, signal });
    },
    async *handleStream({ peer, harnessId, scope, route, body, input, signal }) {
      if (options?.authorizeStream && !options.authorizeStream(peer, route)) {
        throw new Error("Forbidden: observer role cannot perform this operation");
      }
      if (catalogHost && !scope.length && route === catalogStreamRoute) {
        for await (const item of streamStateSyncHost(catalogHost, signal)) {
          yield JSON.stringify(item);
        }
        return;
      }
      const targetRuntime = await resolveRuntime(harnessId, peer);
      if (!isServerTransport(targetRuntime)) {
        yield* (targetRuntime as TransportClient).stream(route, { scope, body, input, signal });
        return;
      }
      yield* dispatchServerStream(targetRuntime, route, { scope, body, input, signal });
    },
  });
}
