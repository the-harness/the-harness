import { once } from "node:events";
import http2, {
  type ClientHttp2Session,
  type IncomingHttpHeaders,
  type ServerHttp2Stream,
} from "node:http2";
import { createInterface } from "node:readline";
import { Readable, type Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  dispatchServerCall,
  dispatchServerStream,
  TransportMeta,
  type ServerTransport,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import { isDuplexClosed } from "./duplex.ts";

interface StdioMeta {
  readonly scope?: readonly string[];
  readonly route?: string;
  readonly input?: string;
  readonly meta?: Record<string, unknown>;
}

function encodeStdioMeta(route: string, options: TransportCallOptions): string {
  const serializedMeta = options.meta
    ? TransportMeta.serialize(options.meta, serializeValue)
    : undefined;
  const hasMeta = serializedMeta !== undefined && Object.keys(serializedMeta).length > 0;
  return encodeURIComponent(
    JSON.stringify({
      scope: options.scope,
      route,
      input: options.input,
      ...(hasMeta ? { meta: serializedMeta } : {}),
    } satisfies StdioMeta),
  );
}

type StdioStreamFrame =
  | { type: "stream:data"; data: string; encoding?: "base64" }
  | { type: "stream:end" }
  | { type: "stream:error"; error: string };

async function readStreamText(stream: ServerHttp2Stream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readRequestBody(
  stream: ServerHttp2Stream,
  headers: IncomingHttpHeaders,
): Promise<TransportPayload | undefined> {
  const ct = headers["content-type"];
  if (ct === "application/octet-stream") {
    return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
  }
  if (typeof ct === "string" && ct.startsWith("text/plain")) {
    return await readStreamText(stream);
  }
  return undefined;
}

function sendBody(req: http2.ClientHttp2Stream, body: TransportPayload | undefined): void {
  if (body instanceof ReadableStream) {
    void pipeline(Readable.fromWeb(body as any), req).catch(() => {});
  } else if (body instanceof Uint8Array || typeof body === "string") {
    req.end(body);
  } else {
    req.end();
  }
}

function bodyHeaders(body: TransportPayload | undefined): Record<string, string> {
  if (body instanceof ReadableStream || body instanceof Uint8Array) {
    return { "content-type": "application/octet-stream" };
  }
  if (typeof body === "string") {
    return { "content-type": "text/plain; charset=utf-8" };
  }
  return {};
}

function canCloseStream(
  stream: http2.Http2Stream,
  session: http2.Http2Session | undefined,
  closed: boolean,
): boolean {
  return !closed && !stream.closed && !stream.destroyed && !!session && !session.closed && !session.destroyed;
}

export function createHttp2Client(
  getSession: () => ClientHttp2Session,
  isDisposed: () => boolean,
  isSessionClosed: (session: ClientHttp2Session) => boolean = () => false,
) {
  async function handleCall(
    route: string,
    options: TransportCallOptions = {},
  ): Promise<TransportPayload | void> {
    const signal = options.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const session = getSession();
    const meta = encodeStdioMeta(route, options);
    const req = session.request({
      ":method": "POST",
      ":path": "/call",
      "x-harness-meta": meta,
      ...bodyHeaders(options.body),
    });

    let binaryStream = false;
    let rejectCall: ((reason: unknown) => void) | undefined;
    const onAbort = () => {
      if (canCloseStream(req, session, isDisposed() || isSessionClosed(session))) {
        req.close(http2.constants.NGHTTP2_CANCEL);
      }
      rejectCall?.(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };

    const callPromise = new Promise<TransportPayload | void>((resolve, reject) => {
      rejectCall = reject;
      req.on("error", reject);
      req.once("close", () => {
        reject(new Error(isDisposed() ? "Stdio transport disposed" : "Stdio HTTP/2 stream closed"));
      });
      req.once("response", (headers) => {
        if (headers["x-harness-binary"] === "1") {
          if (headers["x-harness-binary-kind"] === "bytes") {
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.once("end", () => {
              const buf = Buffer.concat(chunks);
              resolve(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
            });
            return;
          }
          binaryStream = true;
          req.once("close", () => signal.removeEventListener("abort", onAbort));
          resolve(Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>);
          return;
        }

        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.once("end", () => {
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              ok: boolean;
              result?: string;
              error?: string;
            };
            if (payload.ok) {
              resolve(payload.result);
            } else {
              reject(new Error(payload.error || "Unknown stdio RPC error"));
            }
          } catch (err) {
            reject(err);
          }
        });
      });
    });

    signal.addEventListener("abort", onAbort, { once: true });
    sendBody(req, options.body);

    try {
      return await callPromise;
    } finally {
      if (!binaryStream) signal.removeEventListener("abort", onAbort);
    }
  }

  async function* handleStream(
    route: string,
    options: TransportCallOptions = {},
  ): AsyncIterable<string | Uint8Array> {
    const signal = options.signal ?? new AbortController().signal;
    if (signal.aborted) return;
    const session = getSession();
    const meta = encodeStdioMeta(route, options);
    const req = session.request({
      ":method": "POST",
      ":path": "/stream",
      "x-harness-meta": meta,
      ...bodyHeaders(options.body),
    });

    const rl = createInterface({ input: req, crlfDelay: Infinity });
    let failure: Error | undefined;
    req.on("error", (error: Error) => {
      failure = error;
      rl.close();
    });
    const onAbort = () => {
      rl.close();
      if (canCloseStream(req, session, isDisposed() || isSessionClosed(session))) {
        req.close(http2.constants.NGHTTP2_CANCEL);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    sendBody(req, options.body);
    try {
      for await (const line of rl) {
        if (signal.aborted) return;
        const trimmed = line.trim();
        if (!trimmed) continue;
        const frame = JSON.parse(trimmed) as StdioStreamFrame;
        if (frame.type === "stream:error") {
          throw new Error(frame.error);
        }
        if (frame.type === "stream:end") {
          return;
        }
        if (frame.type === "stream:data") {
          yield frame.encoding === "base64" ? Buffer.from(frame.data, "base64") : frame.data;
        }
      }
      if (signal.aborted) return;
      if (failure) throw failure;
      throw new Error(
        isDisposed() ? "Stdio transport disposed" : "Stdio stream ended without end frame",
      );
    } finally {
      rl.close();
      signal.removeEventListener("abort", onAbort);
      if (canCloseStream(req, session, isDisposed() || isSessionClosed(session))) {
        req.close(http2.constants.NGHTTP2_CANCEL);
      }
    }
  }

  return { handleCall, handleStream };
}

export function attachHttp2Server(
  serverTransport: ServerTransport,
  duplex: Duplex,
  onReverseStream?: (stream: ServerHttp2Stream) => void,
): () => void {
  const server = http2.createServer();
  server.on("error", () => {});
  server.on("sessionError", () => {});
  let disposed = false;
  const isClosed = () => disposed || isDuplexClosed(duplex);

  server.on("stream", async (http2Stream, headers) => {
    const stream = http2Stream as ServerHttp2Stream;
    stream.on("error", () => {});
    if (disposed) {
      if (canCloseStream(stream, stream.session, isClosed())) {
        stream.close(http2.constants.NGHTTP2_CANCEL);
      }
      return;
    }
    const reqPath = headers[":path"];
    if (reqPath === "/reverse") {
      if (!onReverseStream) {
        stream.respond({ ":status": 404 });
        stream.end();
        return;
      }
      stream.respond({ ":status": 200 });
      try {
        onReverseStream(stream);
      } catch {
        if (canCloseStream(stream, stream.session, isClosed())) {
          stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
        }
      }
      return;
    }

    const rawMeta = headers["x-harness-meta"];
    if (typeof rawMeta !== "string" || !rawMeta) {
      stream.respond({ ":status": 400, "content-type": "application/json" });
      stream.end(JSON.stringify({ ok: false, error: "Missing x-harness-meta header" }));
      return;
    }

    let meta: StdioMeta;
    let transportMeta: TransportMeta | undefined;
    try {
      meta = JSON.parse(decodeURIComponent(rawMeta)) as StdioMeta;
      if (meta.meta !== undefined) {
        if (typeof meta.meta !== "object" || meta.meta === null || Array.isArray(meta.meta)) {
          throw new Error("Invalid transport meta");
        }
        transportMeta = TransportMeta.deserialize(meta.meta, deserializeValue);
      }
    } catch {
      stream.respond({ ":status": 400, "content-type": "application/json" });
      stream.end(JSON.stringify({ ok: false, error: "Invalid x-harness-meta header" }));
      return;
    }

    const ac = new AbortController();
    const onStreamEnd = () => {
      if (!stream.writableEnded) ac.abort();
    };
    stream.on("aborted", onStreamEnd);
    stream.on("error", onStreamEnd);
    stream.on("close", onStreamEnd);

    if (reqPath === "/call") {
      try {
        const body = await readRequestBody(stream, headers);
        if (disposed || ac.signal.aborted) return;
        const result = await dispatchServerCall(serverTransport, meta.route ?? "", {
          scope: meta.scope,
          body,
          input: meta.input,
          signal: ac.signal,
          meta: transportMeta,
        });
        if (ac.signal.aborted || stream.destroyed) return;
        if (result instanceof Uint8Array) {
          stream.respond({
            ":status": 200,
            "content-type": "application/octet-stream",
            "x-harness-binary": "1",
            "x-harness-binary-kind": "bytes",
          });
          stream.end(result);
        } else if (result instanceof ReadableStream) {
          stream.respond({
            ":status": 200,
            "content-type": "application/octet-stream",
            "x-harness-binary": "1",
          });
          await pipeline(Readable.fromWeb(result as any), stream);
        } else {
          stream.respond({ ":status": 200, "content-type": "application/json" });
          stream.end(JSON.stringify({ ok: true, result }));
        }
      } catch (error) {
        if (ac.signal.aborted || stream.destroyed) return;
        const message = error instanceof Error ? error.message : String(error);
        if (!stream.headersSent) {
          stream.respond({ ":status": 200, "content-type": "application/json" });
          stream.end(JSON.stringify({ ok: false, error: message }));
        } else if (canCloseStream(stream, stream.session, isClosed())) {
          stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
        }
      }
      return;
    }

    if (reqPath === "/stream") {
      try {
        const body = await readRequestBody(stream, headers);
        if (disposed || ac.signal.aborted) return;
        const chunks = dispatchServerStream(serverTransport, meta.route ?? "", {
          scope: meta.scope,
          body,
          input: meta.input,
          signal: ac.signal,
          meta: transportMeta,
        });
        stream.respond({ ":status": 200, "content-type": "application/x-ndjson" });
        for await (const chunk of chunks) {
          if (ac.signal.aborted || stream.destroyed) break;
          const frame: StdioStreamFrame =
            typeof chunk === "string"
              ? { type: "stream:data", data: chunk }
              : { type: "stream:data", data: Buffer.from(chunk).toString("base64"), encoding: "base64" };
          if (!stream.write(`${JSON.stringify(frame)}\n`)) {
            await once(stream, "drain", { signal: ac.signal });
          }
        }
        if (!ac.signal.aborted && !stream.destroyed) {
          stream.end(`${JSON.stringify({ type: "stream:end" })}\n`);
        }
      } catch (error) {
        if (!ac.signal.aborted && !stream.destroyed) {
          const message = error instanceof Error ? error.message : String(error);
          if (!stream.headersSent) {
            stream.respond({ ":status": 200, "content-type": "application/x-ndjson" });
          }
          stream.end(`${JSON.stringify({ type: "stream:error", error: message })}\n`);
        }
      }
      return;
    }

    stream.respond({ ":status": 404 });
    stream.end();
  });

  server.emit("connection", duplex);

  return () => {
    if (disposed) return;
    disposed = true;
    server.close();
    duplex.destroy();
  };
}
