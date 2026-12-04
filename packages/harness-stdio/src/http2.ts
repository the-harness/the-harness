import http2, {
  type ClientHttp2Session,
  type IncomingHttpHeaders,
  type ServerHttp2Stream,
} from "node:http2";
import { createInterface } from "node:readline";
import { Duplex, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { RootServerTransport, TransportPayload } from "@harness/transport";

interface StdioMeta {
  readonly scope?: readonly string[];
  readonly path?: string;
}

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

export function createHttp2Client(
  getSession: () => ClientHttp2Session,
  isDisposed: () => boolean,
) {
  async function handleCall(
    route: string,
    scope: readonly string[],
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): Promise<TransportPayload | void> {
    signal.throwIfAborted();
    const session = getSession();
    const meta = encodeURIComponent(JSON.stringify({ scope, path: `/rpc/${route}` }));
    const req = session.request({
      ":method": "POST",
      ":path": "/call",
      "x-harness-meta": meta,
      ...bodyHeaders(body),
    });

    let rejectCall: ((reason: unknown) => void) | undefined;
    const onAbort = () => {
      req.close(http2.constants.NGHTTP2_CANCEL);
      rejectCall?.(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    sendBody(req, body);

    try {
      return await new Promise<TransportPayload | void>((resolve, reject) => {
        rejectCall = reject;
        req.once("error", reject);
        req.once("close", () => {
          reject(new Error(isDisposed() ? "Stdio harness disposed" : "Stdio HTTP/2 stream closed"));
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
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function* handleStream(
    path: string,
    scope: readonly string[],
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ): AsyncIterable<string | Uint8Array> {
    if (signal.aborted) return;
    const session = getSession();
    const meta = encodeURIComponent(JSON.stringify({ scope, path }));
    const req = session.request({
      ":method": "POST",
      ":path": "/stream",
      "x-harness-meta": meta,
      ...bodyHeaders(body),
    });

    const onAbort = () => {
      req.close(http2.constants.NGHTTP2_CANCEL);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    sendBody(req, body);

    const rl = createInterface({ input: req, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        if (signal.aborted) return;
        const trimmed = line.trim();
        if (!trimmed) continue;
        const frame = JSON.parse(trimmed) as
          | { type: "stream:data"; data: string }
          | { type: "stream:end" }
          | { type: "stream:error"; error: string };
        if (frame.type === "stream:error") {
          throw new Error(frame.error);
        }
        if (frame.type === "stream:end") {
          return;
        }
        if (frame.type === "stream:data") {
          yield frame.data;
        }
      }
      if (isDisposed()) {
        throw new Error("Stdio harness disposed");
      }
    } finally {
      rl.close();
      signal.removeEventListener("abort", onAbort);
      if (!req.closed) {
        req.close(http2.constants.NGHTTP2_CANCEL);
      }
    }
  }

  return { handleCall, handleStream };
}

export function attachHttp2Server(
  serverTransport: RootServerTransport,
  duplex: Duplex,
  onReverseStream?: (stream: ServerHttp2Stream) => void,
): () => void {
  const server = http2.createServer();

  server.on("stream", async (stream, headers) => {
    const reqPath = headers[":path"];
    if (reqPath === "/reverse") {
      if (!onReverseStream) {
        stream.respond({ ":status": 404 });
        stream.end();
        return;
      }
      stream.respond({ ":status": 200 });
      onReverseStream(stream);
      return;
    }

    const rawMeta = headers["x-harness-meta"];
    if (typeof rawMeta !== "string" || !rawMeta) {
      stream.respond({ ":status": 400, "content-type": "application/json" });
      stream.end(JSON.stringify({ ok: false, error: "Missing x-harness-meta header" }));
      return;
    }

    let meta: StdioMeta;
    try {
      meta = JSON.parse(decodeURIComponent(rawMeta)) as StdioMeta;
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
        const route = (meta.path ?? "").replace(/^\/rpc\//, "");
        const result = await serverTransport.handleCall(meta.scope ?? [], route, body, ac.signal);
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
        } else {
          stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
        }
      }
      return;
    }

    if (reqPath === "/stream") {
      try {
        const body = await readRequestBody(stream, headers);
        const chunks = serverTransport.handleStream(
          meta.scope ?? [],
          meta.path ?? "",
          body,
          ac.signal,
        );
        stream.respond({ ":status": 200, "content-type": "application/x-ndjson" });
        for await (const chunk of chunks) {
          if (ac.signal.aborted || stream.destroyed) break;
          stream.write(`${JSON.stringify({ type: "stream:data", data: chunk })}\n`);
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
    server.close();
    duplex.destroy();
  };
}
