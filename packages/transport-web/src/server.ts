import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Duplex } from "node:stream";
import { gzipSync } from "node:zlib";
import { inject } from "@harness/di";
import {
  decodeTransportResourceBytes,
  dispatchServerCall,
  dispatchServerStream,
  encodeResourceRoute,
  ServerTransport,
  TransportDisconnectedError,
  type TransportPayload,
} from "@harness/transport";
import { getCurrentScope, onScopeDispose } from "reactivity";
import { WebSocketServer, type WebSocket } from "ws";

function isTransportDisconnected(error: unknown): boolean {
  return (
    error instanceof TransportDisconnectedError ||
    (error instanceof Error && error.name === "TransportDisconnectedError")
  );
}

export interface WebTransportPeer {
  readonly peerId: string;
}

export interface WebTransportServerContext<TPeer extends WebTransportPeer = WebTransportPeer> {
  readonly peer: TPeer;
  readonly harnessId?: string;
}

export interface WebTransportCallContext<TPeer extends WebTransportPeer = WebTransportPeer>
  extends WebTransportServerContext<TPeer> {
  readonly scope: readonly string[];
  readonly route: string;
  readonly body: TransportPayload | undefined;
  readonly input?: string;
  readonly signal: AbortSignal;
}

export interface WebTransportStreamContext<TPeer extends WebTransportPeer = WebTransportPeer>
  extends WebTransportServerContext<TPeer> {
  readonly scope: readonly string[];
  readonly route: string;
  readonly body: TransportPayload | undefined;
  readonly input?: string;
  readonly signal: AbortSignal;
}

export interface WebTransportServerOptions<TPeer extends WebTransportPeer = WebTransportPeer> {
  readonly httpServer?: HttpServer;
  readonly path?: string;
  readonly authenticate?: (req: IncomingMessage) => Promise<TPeer | undefined> | TPeer | undefined;
  readonly resolveServerTransport?: (
    context: WebTransportServerContext<TPeer>,
  ) => Promise<ServerTransport> | ServerTransport;
  readonly handleCall?: (
    context: WebTransportCallContext<TPeer>,
  ) => Promise<TransportPayload | void>;
  readonly handleStream?: (
    context: WebTransportStreamContext<TPeer>,
  ) => AsyncIterable<string | Uint8Array>;
  readonly onReadyPayload?: (peer: TPeer) => Record<string, unknown>;
  readonly onConnection?: (
    peer: TPeer,
    close: (code?: number, reason?: string) => void,
  ) => (() => void) | void;
}

interface TransportFrame {
  readonly type: string;
  readonly id: string;
  readonly harnessId?: string;
  readonly scope?: readonly string[];
  readonly route?: string;
  readonly input?: string;
  readonly body?: string;
}

interface BinaryTicketEntry {
  readonly payload: Uint8Array | ReadableStream<Uint8Array>;
  readonly peerId: string;
  readonly expiresAt: number;
}

export class WebTransportServer<TPeer extends WebTransportPeer = WebTransportPeer> {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly binaryTickets = new Map<string, BinaryTicketEntry>();
  private readonly httpServer?: HttpServer;
  private readonly onRequest?: (req: IncomingMessage, res: ServerResponse) => void;
  private readonly onUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  private readonly existingRequestListeners: Array<
    (req: IncomingMessage, res: ServerResponse) => void
  > = [];
  readonly handleRequest: (req: IncomingMessage, res: ServerResponse) => boolean;
  readonly handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  private disposed = false;

  constructor(options: WebTransportServerOptions<TPeer>) {
    const defaultServerTransport =
      options.resolveServerTransport || (options.handleCall && options.handleStream)
        ? undefined
        : inject(ServerTransport);
    const resolveServerTransport =
      options.resolveServerTransport ??
      (() => defaultServerTransport!);

    const httpServer = options.httpServer;
    this.httpServer = httpServer;
    const wsPath = options.path ?? "/api/transport/ws";
    const callPath = wsPath.replace(/\/ws$/, "/call");
    const streamPath = wsPath.replace(/\/ws$/, "/stream");
    const blobPrefix = wsPath.replace(/\/ws$/, "/blob/");
    const resourcePrefix = wsPath.replace(/\/ws$/, "/resource/");

    const issueBinaryTicket = (
      payload: Uint8Array | ReadableStream<Uint8Array>,
      peerId: string,
    ): string => {
      const now = Date.now();
      for (const [k, v] of this.binaryTickets) {
        if (v.expiresAt <= now) this.binaryTickets.delete(k);
      }
      const ticket = randomUUID();
      this.binaryTickets.set(ticket, { payload, peerId, expiresAt: now + 30_000 });
      return ticket;
    };

    const authenticate = async (req: IncomingMessage): Promise<TPeer | undefined> => {
      if (!options.authenticate) {
        return { peerId: "anonymous" } as TPeer;
      }
      try {
        return await options.authenticate(req);
      } catch {
        return undefined;
      }
    };

    const executeCall = async (
      peer: TPeer,
      frame: Pick<TransportFrame, "harnessId" | "scope" | "route" | "input">,
      body: TransportPayload | undefined,
      signal: AbortSignal,
    ): Promise<TransportPayload | void> => {
      const scope = frame.scope ?? [];
      const route = frame.route ?? "";
      if (options.handleCall) {
        return await options.handleCall({
          peer,
          harnessId: frame.harnessId,
          scope,
          route,
          body,
          input: frame.input,
          signal,
        });
      }
      const serverTransport = await resolveServerTransport({ peer, harnessId: frame.harnessId });
      if (signal.aborted) return undefined;
      return await dispatchServerCall(serverTransport, route, {
        scope,
        body,
        input: frame.input,
        signal,
      });
    };

    const executeStream = async (
      peer: TPeer,
      frame: Pick<TransportFrame, "harnessId" | "scope" | "route" | "input">,
      body: TransportPayload | undefined,
      signal: AbortSignal,
    ): Promise<AsyncIterable<string | Uint8Array>> => {
      const scope = frame.scope ?? [];
      const route = frame.route ?? "";
      if (options.handleStream) {
        return options.handleStream({
          peer,
          harnessId: frame.harnessId,
          scope,
          route,
          body,
          input: frame.input,
          signal,
        });
      }
      const serverTransport = await resolveServerTransport({ peer, harnessId: frame.harnessId });
      return dispatchServerStream(serverTransport, route, {
        scope,
        body,
        input: frame.input,
        signal,
      });
    };

    const writeBinaryResponse = async (
      res: ServerResponse,
      payload: Uint8Array | ReadableStream<Uint8Array>,
    ): Promise<void> => {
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
    };

    const handleHttpTransport = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const isBlob = url.pathname.startsWith(blobPrefix) && req.method === "GET";
      const isResource =
        url.pathname.startsWith(resourcePrefix) && (req.method === "GET" || req.method === "HEAD");
      const isCall = url.pathname === callPath && req.method === "POST";
      const isStream = url.pathname === streamPath && req.method === "POST";
      if (!isBlob && !isResource && !isCall && !isStream) return;

      const peer = await authenticate(req);
      if (!peer) {
        res.writeHead(401, { "content-type": "application/json" }).end(
          JSON.stringify({ ok: false, error: "Unauthorized" }),
        );
        return;
      }

      if (isBlob) {
        const ticket = decodeURIComponent(url.pathname.slice(blobPrefix.length));
        const entry = this.binaryTickets.get(ticket);
        this.binaryTickets.delete(ticket);
        if (!entry || entry.expiresAt <= Date.now() || entry.peerId !== peer.peerId) {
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

      if (isResource) {
        const route = decodeURIComponent(url.pathname.slice(resourcePrefix.length));
        const scope = url.searchParams.getAll("scope");
        const harnessId = url.searchParams.get("harnessId") ?? undefined;
        const input = url.searchParams.get("input") ?? undefined;
        const ac = new AbortController();
        const onClose = () => {
          if (!res.writableEnded) ac.abort();
        };
        req.on("aborted", onClose);
        res.on("close", onClose);
        try {
          const raw = await executeCall(
            peer,
            { harnessId, scope, route: encodeResourceRoute(route), input },
            undefined,
            ac.signal,
          );
          if (ac.signal.aborted || res.writableEnded) return;
          const decoded = decodeTransportResourceBytes(raw);
          if (!decoded) {
            res.writeHead(404, { "cache-control": "no-store" }).end();
            return;
          }
          const { meta, bodyBytes } = decoded;
          const headers: Record<string, string> = {
            "content-type": meta.contentType,
            "cache-control": meta.immutable
              ? "private, max-age=31536000, immutable"
              : "private, no-cache",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            vary: "Accept-Encoding",
          };
          if (meta.text) headers["x-harness-resource-text"] = "1";
          if (meta.etag) {
            headers.etag = meta.etag;
            if (req.headers["if-none-match"] === meta.etag) {
              res.writeHead(304, headers).end();
              return;
            }
          }
          if (req.method === "HEAD") {
            res.writeHead(200, headers).end();
            return;
          }
          const compressible =
            bodyBytes.byteLength >= 1024 &&
            /\b(json|xml|svg|javascript)\b|^text\//i.test(meta.contentType);
          const acceptEncoding = String(req.headers["accept-encoding"] ?? "");
          const payload =
            compressible && /\bgzip\b/i.test(acceptEncoding)
              ? ((headers["content-encoding"] = "gzip"), gzipSync(bodyBytes))
              : bodyBytes;
          res.writeHead(200, headers).end(payload);
        } catch (error) {
          if (ac.signal.aborted || res.writableEnded) return;
          const message = error instanceof Error ? error.message : String(error);
          const status = message.startsWith("Forbidden:")
            ? 403
            : message.startsWith("Unknown call route:")
              ? 404
              : 500;
          if (!res.headersSent) {
            res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(
              JSON.stringify({ ok: false, error: message }),
            );
          } else {
            res.destroy();
          }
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
        const stream = await executeStream(peer, frame, binaryInput, ac.signal);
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
    };

    this.handleRequest = (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (
        ((url.pathname === callPath || url.pathname === streamPath) && req.method === "POST") ||
        (url.pathname.startsWith(blobPrefix) && req.method === "GET") ||
        (url.pathname.startsWith(resourcePrefix) && (req.method === "GET" || req.method === "HEAD"))
      ) {
        void handleHttpTransport(req, res);
        return true;
      }
      return false;
    };

    this.handleUpgrade = (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== wsPath) return false;
      void (async () => {
        const authenticatedPeer = await authenticate(req);
        if (!authenticatedPeer) {
          socket.end(
            "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            () => socket.destroy(),
          );
          return;
        }
        if (socket.destroyed) return;
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.wss.emit("connection", ws, req, authenticatedPeer);
        });
      })().catch(() => socket.destroy());
      return true;
    };

    if (httpServer) {
      this.existingRequestListeners = httpServer.listeners("request") as Array<
        (req: IncomingMessage, res: ServerResponse) => void
      >;
      httpServer.removeAllListeners("request");
      this.onRequest = (req, res) => {
        if (this.handleRequest(req, res)) return;
        for (const listener of this.existingRequestListeners) {
          listener.call(httpServer, req, res);
        }
      };
      httpServer.on("request", this.onRequest);

      this.onUpgrade = (req, socket, head) => {
        this.handleUpgrade(req, socket, head);
      };
      httpServer.on("upgrade", this.onUpgrade);
    }

    this.wss.on("connection", (ws: WebSocket, _req: IncomingMessage, peer: TPeer) => {
      const activeRequests = new Map<string, AbortController>();
      const activeStreams = new Map<string, AbortController>();
      const disposeConnection = options.onConnection?.(peer, (code = 4403, reason = "Forbidden") => {
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
          ws.close(code, reason);
        }
      });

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
            ...(options.onReadyPayload?.(peer) ?? {}),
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
                const binaryTicket = issueBinaryTicket(result, peer.peerId);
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
              ...(isTransportDisconnected(error) ? { disconnected: true } : {}),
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
            const stream = await executeStream(peer, frame, frame.body, ac.signal);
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
                ...(isTransportDisconnected(error) ? { disconnected: true } : {}),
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
        disposeConnection?.();
        for (const request of activeRequests.values()) request.abort();
        activeRequests.clear();
        for (const ac of activeStreams.values()) {
          ac.abort();
        }
        activeStreams.clear();
      });
    });

    if (getCurrentScope()) {
      onScopeDispose(() => this.dispose());
    }
  }

  closeConnections(): void {
    for (const client of this.wss.clients) {
      client.terminate();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.httpServer) {
      if (this.onRequest) this.httpServer.off("request", this.onRequest);
      if (this.onUpgrade) this.httpServer.off("upgrade", this.onUpgrade);
      for (const listener of this.existingRequestListeners) {
        this.httpServer.on("request", listener);
      }
    }
    this.closeConnections();
    this.wss.close();
    this.binaryTickets.clear();
  }
}
