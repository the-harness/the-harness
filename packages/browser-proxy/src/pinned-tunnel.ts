import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import type { SsrfPolicy } from "./contract.ts";
import { checkSsrf } from "./ssrf-guard.ts";

export interface PinnedTunnel {
  readonly port: number;
  readonly proxyUrl: string;
  close(): Promise<void>;
}

function verifyBasicAuth(headerVal: string | undefined, expectedHeader: Buffer): boolean {
  if (!headerVal) return false;
  const actual = Buffer.from(headerVal, "utf8");
  if (actual.length !== expectedHeader.length) return false;
  return crypto.timingSafeEqual(actual, expectedHeader);
}

function parseConnectTarget(raw: string): { readonly host: string; readonly port: number } | null {
  if (!raw) return null;
  if (raw.startsWith("[")) {
    const closeIdx = raw.indexOf("]:");
    if (closeIdx <= 1) return null;
    const host = raw.slice(0, closeIdx + 1);
    const port = Number(raw.slice(closeIdx + 2));
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  const colonIdx = raw.lastIndexOf(":");
  if (colonIdx <= 0) return null;
  const host = raw.slice(0, colonIdx);
  const port = Number(raw.slice(colonIdx + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/**
 * Localhost-only HTTP/CONNECT proxy that validates SSRF and pins TCP sockets to
 * verified IPs so native HTTP clients (e.g. impit) cannot suffer DNS-rebinding TOCTOU.
 */
export async function createPinnedTunnel(getPolicy: () => SsrfPolicy): Promise<PinnedTunnel> {
  const secret = crypto.randomBytes(32).toString("hex");
  const expectedAuth = Buffer.from(
    `Basic ${Buffer.from(`u:${secret}`, "utf8").toString("base64")}`,
    "utf8",
  );
  const activeSockets = new Set<Duplex>();

  const server = http.createServer((req, res) => {
    void (async () => {
      if (!verifyBasicAuth(req.headers["proxy-authorization"], expectedAuth)) {
        res.writeHead(407, { "proxy-authenticate": 'Basic realm="harness-tunnel"' });
        res.end("Proxy Authentication Required");
        return;
      }

      let parsed: URL;
      try {
        parsed = new URL(req.url || "");
      } catch {
        res.writeHead(400).end("Bad Request");
        return;
      }
      if (parsed.protocol !== "http:") {
        res.writeHead(403).end("Forbidden");
        return;
      }

      const ssrf = await checkSsrf(parsed.href, getPolicy());
      if (!ssrf.ok || ssrf.ips.length === 0) {
        res.writeHead(403).end(`SSRF blocked: ${ssrf.ok ? "No IP" : ssrf.reason}`);
        return;
      }

      const pinnedIp = ssrf.ips[0]!;
      const family = net.isIP(pinnedIp) === 6 ? 6 : 4;
      const port = Number(parsed.port || 80);

      const forwardHeaders: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        const lower = k.toLowerCase();
        if (lower === "proxy-authorization" || lower === "proxy-connection") continue;
        forwardHeaders[k] = v;
      }
      if (!forwardHeaders["host"] && !forwardHeaders["Host"]) {
        forwardHeaders["host"] = parsed.host;
      }

      const upstreamReq = http.request(
        {
          host: pinnedIp,
          port,
          family,
          method: req.method,
          path: `${parsed.pathname}${parsed.search}`,
          headers: forwardHeaders,
          timeout: 30_000,
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );

      upstreamReq.on("error", () => {
        if (!res.headersSent) res.writeHead(502).end("Bad Gateway");
        else res.destroy();
      });
      upstreamReq.on("timeout", () => {
        upstreamReq.destroy(new Error("Upstream timeout"));
      });
      res.on("close", () => {
        if (!upstreamReq.destroyed) upstreamReq.destroy();
      });

      req.pipe(upstreamReq);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(502).end("Bad Gateway");
    });
  });

  server.on("connection", (socket) => {
    activeSockets.add(socket);
    socket.once("close", () => activeSockets.delete(socket));
  });

  server.on("connect", (req, clientSocket, head) => {
    activeSockets.add(clientSocket);
    clientSocket.once("close", () => activeSockets.delete(clientSocket));

    void (async () => {
      if (!verifyBasicAuth(req.headers["proxy-authorization"], expectedAuth)) {
        clientSocket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
        return;
      }

      const target = parseConnectTarget(req.url || "");
      if (!target) {
        clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
        return;
      }

      const ssrf = await checkSsrf(`https://${target.host}:${target.port}/`, getPolicy());
      if (!ssrf.ok || ssrf.ips.length === 0) {
        clientSocket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }

      const pinnedIp = ssrf.ips[0]!;
      const family = net.isIP(pinnedIp) === 6 ? 6 : 4;
      const upstreamSocket = net.connect({
        host: pinnedIp,
        port: target.port,
        family,
      });
      activeSockets.add(upstreamSocket);
      upstreamSocket.once("close", () => activeSockets.delete(upstreamSocket));
      upstreamSocket.setTimeout(15_000);

      let connected = false;
      const closeBoth = () => {
        if (!clientSocket.destroyed) clientSocket.destroy();
        if (!upstreamSocket.destroyed) upstreamSocket.destroy();
      };

      upstreamSocket.once("connect", () => {
        connected = true;
        upstreamSocket.setTimeout(0);
        if (clientSocket.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstreamSocket.write(head);
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });

      upstreamSocket.on("timeout", () => {
        if (!connected && !clientSocket.destroyed) {
          clientSocket.end("HTTP/1.1 504 Gateway Timeout\r\n\r\n");
        }
        closeBoth();
      });
      upstreamSocket.on("error", () => {
        if (!connected && !clientSocket.destroyed) {
          clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        }
        closeBoth();
      });
      clientSocket.on("error", closeBoth);
      clientSocket.on("close", () => {
        if (!upstreamSocket.destroyed) upstreamSocket.destroy();
      });
    })().catch(() => {
      if (!clientSocket.destroyed) clientSocket.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    port,
    proxyUrl: `http://u:${secret}@127.0.0.1:${port}`,
    async close() {
      for (const s of activeSockets) {
        try {
          s.destroy();
        } catch {}
      }
      activeSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
