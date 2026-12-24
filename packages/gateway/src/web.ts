import type { IncomingMessage, Server as HttpServer } from "node:http";
import { hostname } from "node:os";
import { AccessAuthority, AccessDeniedError } from "@harness/access";
import type { ServerTransport, TransportClient } from "@harness/transport";
import { WebTransportServer, type WebTransportPeer } from "@harness/transport-web/server";
import { effectScope, toValue, watch } from "reactivity";
import {
  createGatewayRouter,
  type GatewayPeer,
  type GatewayRouter,
  type GatewayTarget,
  type HarnessRegistry,
} from "./index.ts";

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

export function registerLocalHarness(
  registry: HarnessRegistry,
  harnessId: string,
  resolveRuntime: () => Promise<ServerTransport | TransportClient>,
): void {
  registry.register({
    meta: { harnessId, name: "Local", kind: "local", location: hostname() },
    resolveRuntime,
  });
  registry.setDefault(harnessId);
}

// Extensible interface: custom HTTP/WS authentication strategies for attachHttpGateway.
export interface GatewayHttpAuthenticator {
  authenticate(req: IncomingMessage): Promise<GatewayPeer | null> | GatewayPeer | null;
}

export type GatewayAuthenticator = GatewayHttpAuthenticator;

export interface AttachHttpGatewayOptions {
  readonly path?: string;
  readonly authenticators?: readonly GatewayHttpAuthenticator[];
  readonly authorizeRequest?: (peer: GatewayPeer, route: string) => boolean;
  readonly authorizeStream?: (peer: GatewayPeer, path: string) => boolean;
}

export type AttachGatewayOptions = AttachHttpGatewayOptions;

type AuthenticatedGatewayPeer = WebTransportPeer & GatewayPeer;

function isGatewayRouter(value: GatewayTarget | GatewayRouter): value is GatewayRouter {
  return (
    typeof value === "object" &&
    value !== null &&
    "call" in value &&
    "stream" in value &&
    "clientForPeer" in value
  );
}

export function attachHttpGateway(
  httpServer: HttpServer,
  target: GatewayTarget | GatewayRouter,
  options?: AttachHttpGatewayOptions,
): void {
  const ownsRouter = !isGatewayRouter(target);
  const router = ownsRouter
    ? createGatewayRouter(target, {
        authorizeRequest: options?.authorizeRequest,
        authorizeStream: options?.authorizeStream,
      })
    : target;

  if (ownsRouter) {
    httpServer.once("close", () => router.dispose());
  }

  async function authenticate(req: IncomingMessage): Promise<AuthenticatedGatewayPeer | undefined> {
    try {
      for (const auth of options?.authenticators ?? []) {
        const result = await auth.authenticate(req);
        if (result) {
          if (toValue(result.authority) == null) {
            return undefined;
          }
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
    onReadyPayload: (peer) => {
      const authority = toValue(peer.authority);
      return {
        surfaceId: peer.surfaceId,
        ...(authority ? { authority: AccessAuthority.serialize(authority) } : {}),
      };
    },
    onConnection(peer, close) {
      const watchScope = effectScope(true);
      watchScope.run(() => {
        watch(
          () => toValue(peer.authority),
          (next) => {
            if (next === null) {
              close(4403, "Forbidden");
            }
          },
          { flush: "sync" },
        );
      });
      if (toValue(peer.authority) === null) {
        watchScope.stop();
        close(4403, "Forbidden");
        return undefined;
      }
      return () => watchScope.stop();
    },
    async handleCall({ peer, harnessId, scope, route, body, input, signal }) {
      if (options?.authorizeRequest && !options.authorizeRequest(peer, route)) {
        throw new AccessDeniedError(`operation not permitted for route "${route}"`);
      }
      return await router.call(peer, harnessId, route, { scope, body, input, signal });
    },
    async *handleStream({ peer, harnessId, scope, route, body, input, signal }) {
      if (options?.authorizeStream && !options.authorizeStream(peer, route)) {
        throw new AccessDeniedError(`stream not permitted for route "${route}"`);
      }
      yield* router.stream(peer, harnessId, route, { scope, body, input, signal });
    },
  });
}

export const attachGateway = attachHttpGateway;
