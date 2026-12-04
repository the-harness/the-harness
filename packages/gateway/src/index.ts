import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { streamStateSyncHost, SyncedValueHost } from "@harness/state-sync";
import {
  extractScopedPath,
  type RootServerTransport,
  type TransportPayload,
} from "@harness/transport";
import { effectScope } from "reactivity";
import { WebSocketServer, type WebSocket } from "ws";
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

// 可拓展接口：外部可实现自定义 HTTP/WS 鉴权策略并组合使用。
export interface GatewayAuthenticator {
  authenticate(req: IncomingMessage): Promise<GatewayPeer | null> | GatewayPeer | null;
}

export interface AttachGatewayOptions {
  readonly path?: string;
  readonly authorizeRequest?: (peer: GatewayPeer, route: string) => boolean;
  readonly authorizeStream?: (peer: GatewayPeer, path: string) => boolean;
  readonly authenticators?: readonly GatewayAuthenticator[];
}

interface TransportFrame {
  readonly type: string;
  readonly id: string;
  readonly harnessId?: string;
  readonly surfaceId?: string;
  readonly role?: SurfaceRole;
  readonly scope?: readonly string[];
  readonly path?: string;
  readonly body?: string;
}

interface BinaryTicketEntry {
  readonly payload: Uint8Array | ReadableStream<Uint8Array>;
  readonly surfaceId: string;
  readonly expiresAt: number;
}

export type GatewayTarget =
  | HarnessRegistry
  | ((harnessId?: string, peer?: GatewayPeer) => Promise<RootServerTransport>);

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

  const catalogRoute = `state-sync:${GatewayStateSyncContract.namespace}.catalog`;
  const connectRoute = `${GatewayRpcContract.namespace}.connectHarness`;
  const wsPath = options?.path ?? "/api/transport/ws";
  const callPath = wsPath.replace(/\/ws$/, "/call");
  const streamPath = wsPath.replace(/\/ws$/, "/stream");
  const blobPrefix = wsPath.replace(/\/ws$/, "/blob/");
  const wss = new WebSocketServer({ noServer: true });
  const binaryTickets = new Map<string, BinaryTicketEntry>();

  function issueBinaryTicket(payload: Uint8Array | ReadableStream<Uint8Array>, surfaceId: string): string {
    const now = Date.now();
    for (const [k, v] of binaryTickets) {
      if (v.expiresAt <= now) binaryTickets.delete(k);
    }
    const ticket = randomUUID();
    binaryTickets.set(ticket, { payload, surfaceId, expiresAt: now + 30_000 });
    return ticket;
  }

  async function authenticate(req: IncomingMessage): Promise<GatewayPeer | undefined> {
    try {
      for (const auth of options?.authenticators ?? []) {
        const result = await auth.authenticate(req);
        if (result) return result;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  function isRequestAllowed(peer: GatewayPeer, route: string): boolean {
    return options?.authorizeRequest
      ? options.authorizeRequest(peer, route)
      : !(peer.role === "observer" && route.startsWith("state-sync:"));
  }

  function stripQuery(path: string): string {
    const q = path.indexOf("?");
    return q === -1 ? path : path.slice(0, q);
  }

  async function executeCall(
    peer: GatewayPeer,
    frame: Pick<TransportFrame, "harnessId" | "scope" | "path">,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): Promise<TransportPayload | void> {
    const resolved = extractScopedPath(frame.scope ?? [], frame.path ?? "");
    const route = stripQuery(resolved.path).replace(/^\/rpc\//, "");
    if (!isRequestAllowed(peer, route)) {
      throw new Error("Forbidden: observer role cannot perform this operation");
    }
    if (catalogHost && route === catalogRoute && !resolved.scope.length) {
      throw new Error("Gateway catalog is read-only");
    }
    if (registry && route === connectRoute && !resolved.scope.length) {
      if (peer.role === "observer" && !options?.authorizeRequest) {
        throw new Error("Forbidden: observer role cannot perform this operation");
      }
      const parsedBody = typeof body === "string" ? JSON.parse(body) : body;
      const { harnessId } = GatewayRpcContract.endpoints.connectHarness.input.parse(parsedBody);
      await registry.resolve(harnessId, peer);
      return undefined;
    }
    const serverTransport = await resolveRuntime(frame.harnessId, peer);
    if (signal.aborted) return undefined;
    const callPathOnly = resolved.path.replace(/^\/rpc\//, "");
    return await serverTransport.handleCall(resolved.scope, callPathOnly, body, signal);
  }

  async function writeBinaryResponse(
    res: ServerResponse,
    payload: Uint8Array | ReadableStream<Uint8Array>,
  ): Promise<void> {
    if (payload instanceof Uint8Array) {
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "x-harness-binary": "1",
        "x-harness-binary-kind": "bytes",
      });
      res.end(payload);
      return;
    }
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "x-harness-binary": "1",
    });
    await pipeline(Readable.fromWeb(payload as any), res);
  }

  async function handleHttpTransport(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const isBlob = url.pathname.startsWith(blobPrefix) && req.method === "GET";
    const isCall = url.pathname === callPath && req.method === "POST";
    const isStream = url.pathname === streamPath && req.method === "POST";
    if (!isBlob && !isCall && !isStream) return;

    const peer = await authenticate(req);
    if (!peer) {
      res.writeHead(401, { "content-type": "application/json" }).end(
        JSON.stringify({ ok: false, error: "Unauthorized" }),
      );
      return;
    }

    if (isBlob) {
      const ticket = decodeURIComponent(url.pathname.slice(blobPrefix.length));
      const entry = binaryTickets.get(ticket);
      binaryTickets.delete(ticket);
      if (!entry || entry.expiresAt <= Date.now() || entry.surfaceId !== peer.surfaceId) {
        res.writeHead(404, { "content-type": "application/json" }).end(
          JSON.stringify({ ok: false, error: "Blob ticket not found or expired" }),
        );
        return;
      }
      try {
        await writeBinaryResponse(res, entry.payload);
      } catch {
        if (!res.writableEnded) res.destroy();
      }
      return;
    }

    const metaHeader = req.headers["x-harness-meta"];
    if (typeof metaHeader !== "string" || !metaHeader) {
      res.writeHead(400, { "content-type": "application/json" }).end(
        JSON.stringify({ ok: false, error: "Missing x-harness-meta header" }),
      );
      return;
    }

    let frame: TransportFrame;
    try {
      frame = JSON.parse(decodeURIComponent(metaHeader)) as TransportFrame;
    } catch {
      res.writeHead(400, { "content-type": "application/json" }).end(
        JSON.stringify({ ok: false, error: "Invalid x-harness-meta header" }),
      );
      return;
    }

    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    req.on("aborted", onClose);
    res.on("close", onClose);

    const binaryInput =
      req.headers["content-type"] === "application/octet-stream"
        ? (Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>)
        : undefined;

    if (isCall) {
      try {
        const result = await executeCall(peer, frame, binaryInput, ac.signal);
        if (ac.signal.aborted || res.writableEnded) return;
        if (result instanceof Uint8Array || result instanceof ReadableStream) {
          await writeBinaryResponse(res, result);
        } else {
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({ ok: true, result }),
          );
        }
      } catch (error) {
        if (ac.signal.aborted || res.writableEnded) return;
        const message = error instanceof Error ? error.message : String(error);
        const status = message.startsWith("Forbidden:") ? 403 : 500;
        if (!res.headersSent) {
          res.writeHead(status, { "content-type": "application/json" }).end(
            JSON.stringify({ ok: false, error: message }),
          );
        } else {
          res.destroy();
        }
      }
      return;
    }

    try {
      const resolved = extractScopedPath(frame.scope ?? [], frame.path ?? "");
      const path = resolved.path.replace(/^\/stream/, "");
      if (options?.authorizeStream && !options.authorizeStream(peer, stripQuery(path))) {
        throw new Error("Forbidden: observer role cannot perform this operation");
      }
      const stream =
        catalogHost && !resolved.scope.length && resolved.path === `/stream/${catalogRoute}`
          ? (async function* () {
              for await (const item of streamStateSyncHost(catalogHost, ac.signal)) {
                yield JSON.stringify(item);
              }
            })()
          : (await resolveRuntime(frame.harnessId, peer)).handleStream(
              resolved.scope,
              resolved.path,
              binaryInput,
              ac.signal,
            );
      res.writeHead(200, {
        "content-type": "application/x-ndjson",
        "cache-control": "no-store",
      });
      for await (const chunk of stream) {
        if (ac.signal.aborted || res.writableEnded) break;
        res.write(`${JSON.stringify({ type: "stream:data", data: chunk })}\n`);
      }
      if (!ac.signal.aborted && !res.writableEnded) {
        res.end(`${JSON.stringify({ type: "stream:end" })}\n`);
      }
    } catch (error) {
      if (!ac.signal.aborted && !res.writableEnded) {
        const message = error instanceof Error ? error.message : String(error);
        if (!res.headersSent) {
          res.writeHead(200, {
            "content-type": "application/x-ndjson",
            "cache-control": "no-store",
          });
        }
        res.end(`${JSON.stringify({ type: "stream:error", error: message })}\n`);
      }
    }
  }

  const existingListeners = httpServer.listeners("request") as Array<
    (req: IncomingMessage, res: ServerResponse) => void
  >;
  httpServer.removeAllListeners("request");
  httpServer.on("request", (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (
      ((url.pathname === callPath || url.pathname === streamPath) && req.method === "POST") ||
      (url.pathname.startsWith(blobPrefix) && req.method === "GET")
    ) {
      void handleHttpTransport(req, res);
      return;
    }
    for (const listener of existingListeners) {
      listener.call(httpServer, req, res);
    }
  });

  httpServer.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== wsPath) return;

    const authenticatedPeer = await authenticate(req);
    if (!authenticatedPeer) {
      socket.end(
        "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        () => socket.destroy(),
      );
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, authenticatedPeer);
    });
  });

  wss.on("connection", (ws: WebSocket, _req: IncomingMessage, peer: GatewayPeer) => {
    const activeRequests = new Map<string, AbortController>();
    const activeStreams = new Map<string, AbortController>();

    const sendFrame = (frame: unknown) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(frame));
      }
    };

    ws.on("message", async (raw) => {
      let frame: TransportFrame;
      try {
        frame = JSON.parse(raw.toString()) as TransportFrame;
      } catch {
        return;
      }

      if (frame.type === "hello") {
        sendFrame({
          type: "ready",
          id: frame.id,
          surfaceId: peer.surfaceId,
          role: peer.role,
        });
        return;
      }

      if (frame.type === "ping") {
        sendFrame({ type: "pong", id: frame.id });
        return;
      }

      if (frame.type === "request:cancel") {
        const request = activeRequests.get(frame.id);
        activeRequests.delete(frame.id);
        request?.abort();
        return;
      }

      if (frame.type === "request") {
        if (activeRequests.has(frame.id)) return;
        const request = new AbortController();
        activeRequests.set(frame.id, request);
        try {
          const result = await executeCall(peer, frame, frame.body, request.signal);
          if (!request.signal.aborted) {
            if (result instanceof Uint8Array || result instanceof ReadableStream) {
              const binaryTicket = issueBinaryTicket(result, peer.surfaceId);
              sendFrame({ type: "response", id: frame.id, ok: true, binaryTicket });
            } else {
              sendFrame({ type: "response", id: frame.id, ok: true, result });
            }
          }
        } catch (error) {
          if (request.signal.aborted) return;
          const message = error instanceof Error ? error.message : String(error);
          sendFrame({
            type: "response",
            id: frame.id,
            ok: false,
            error: message,
          });
        } finally {
          if (activeRequests.get(frame.id) === request) activeRequests.delete(frame.id);
        }
        return;
      }

      if (frame.type === "stream.open" || frame.type === "stream:open") {
        const useColon = frame.type === "stream:open";
        const ac = new AbortController();
        activeStreams.set(frame.id, ac);
        try {
          const resolved = extractScopedPath(frame.scope ?? [], frame.path ?? "");
          const path = useColon ? resolved.path : resolved.path.replace(/^\/stream/, "");
          if (options?.authorizeStream && !options.authorizeStream(peer, stripQuery(path))) {
            throw new Error("Forbidden: observer role cannot perform this operation");
          }
          const stream =
            catalogHost && !resolved.scope.length && resolved.path === `/stream/${catalogRoute}`
              ? (async function* () {
                  for await (const item of streamStateSyncHost(catalogHost, ac.signal)) {
                    yield JSON.stringify(item);
                  }
                })()
              : (await resolveRuntime(frame.harnessId, peer)).handleStream(
                  resolved.scope,
                  path,
                  frame.body,
                  ac.signal,
                );
          for await (const chunk of stream) {
            if (ac.signal.aborted) break;
            sendFrame({
              type: useColon ? "stream:data" : "stream.chunk",
              id: frame.id,
              data: chunk,
            });
          }
          if (!ac.signal.aborted) {
            sendFrame({
              type: useColon ? "stream:end" : "stream.end",
              id: frame.id,
            });
          }
        } catch (error) {
          if (!ac.signal.aborted) {
            const message = error instanceof Error ? error.message : String(error);
            sendFrame({
              type: useColon ? "stream:error" : "stream.error",
              id: frame.id,
              error: useColon ? message : { message },
            });
          }
        } finally {
          activeStreams.delete(frame.id);
        }
        return;
      }

      if (frame.type === "stream.close" || frame.type === "stream:close") {
        const ac = activeStreams.get(frame.id);
        if (ac) {
          ac.abort();
          activeStreams.delete(frame.id);
        }
      }
    });

    ws.on("close", () => {
      for (const request of activeRequests.values()) request.abort();
      activeRequests.clear();
      for (const ac of activeStreams.values()) {
        ac.abort();
      }
      activeStreams.clear();
    });
  });
}
