import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { HttpAccessProvider } from "@harness/http-access-control";
import type { HttpSessionService } from "@harness/http-session";
import { getCurrentScope } from "reactivity";
import type { ShareService } from "./service.ts";
import type { ShareId } from "./types.ts";

const SHARE_BOOTSTRAP_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";

const SHARE_DOCUMENT_PATTERN = /^\/s\/([A-Za-z0-9]{16})\/?$/;
const SHARE_PATH_PATTERN = /^\/s\/([^/]+)\/?$/;
const SHARE_ID_PATTERN = /^[A-Za-z0-9]{16}$/;

async function readJsonBody(request: IncomingMessage, maxBytes = 16 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new Error("Request body too large");
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw.trim() ? JSON.parse(raw) : {};
}

function readCookieValue(request: IncomingMessage, name: string): string | undefined {
  const prefix = `${name}=`;
  return request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

function shareCookiePrefix(origin: URL): string {
  const originHash = createHash("sha256").update(origin.origin).digest("hex").slice(0, 16);
  return `${origin.protocol === "https:" ? "__Host-" : ""}harness_share_${originHash}_`;
}

function shareCookieAttributes(origin: URL): string {
  return `; HttpOnly; Path=/; SameSite=Lax${origin.protocol === "https:" ? "; Secure" : ""}`;
}

function renderShareBootstrapHtml(shareId: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Opening Shared Link</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: system-ui, -apple-system, sans-serif; background: #1e1e1e; color: #cccccc; }
  main { max-width: 26rem; padding: 1.5rem; text-align: center; }
  p { margin: 0.5rem 0 0; font-size: 0.875rem; line-height: 1.4; }
  [data-error] { color: #f48771; }
</style>
</head>
<body>
<main>
  <p id="status" role="status" aria-live="polite">Verifying share link…</p>
</main>
<script>
(async () => {
  const shareId = ${JSON.stringify(shareId)};
  const statusEl = document.getElementById("status");
  const showError = (msg) => {
    if (!statusEl) return;
    statusEl.setAttribute("role", "alert");
    statusEl.setAttribute("data-error", "true");
    statusEl.textContent = msg;
  };
  const secret = location.hash.startsWith("#") ? location.hash.slice(1).trim() : "";
  if (location.hash) {
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!secret) {
    showError("Invalid or incomplete share link (missing secret fragment).");
    return;
  }
  try {
    const response = await fetch("/api/auth/share", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shareId, secret }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      showError((payload && typeof payload.error === "string" && payload.error) || "Invalid or expired share link.");
      return;
    }
    location.reload();
  } catch {
    showError("Unable to redeem share link.");
  }
})();
</script>
</body>
</html>`;
}

export function createShareHttpProvider(
  shares: ShareService,
  sessions: HttpSessionService,
): HttpAccessProvider {
  if (getCurrentScope()?.active) {
    shares.hooks.revoke.use((id, next) => {
      sessions.revokeScope(`share:${id}`);
      next();
    });
  }

  async function verifyShareToken(origin: URL, shareId: ShareId, token: string) {
    const shareAuthority = shares.authority(shareId);
    if (!shareAuthority) return null;
    const session = await sessions.verify(token, origin.origin, `share:${shareId}`);
    if (!session) return null;
    return {
      surfaceId: session.surfaceId,
      authority: () => (session.active.value ? shareAuthority.value : null),
    };
  }

  async function verifyShareCookie(request: IncomingMessage, origin: URL, rawShareId: string) {
    if (!SHARE_ID_PATTERN.test(rawShareId)) return null;
    const shareId = rawShareId as ShareId;
    const token = readCookieValue(request, `${shareCookiePrefix(origin)}${shareId}`);
    if (!token) return null;
    return verifyShareToken(origin, shareId, token);
  }

  return {
    async authenticate(request, origin) {
      if (!origin) return null;
      const url = new URL(request.url ?? "/", "http://localhost");
      if (url.searchParams.has("share")) {
        const values = url.searchParams.getAll("share");
        if (values.length !== 1 || !values[0]) return null;
        return verifyShareCookie(request, origin, values[0]);
      }
      const pathMatch = SHARE_PATH_PATTERN.exec(url.pathname);
      if (pathMatch) {
        if (request.headers.upgrade) return null;
        let decoded: string;
        try {
          decoded = decodeURIComponent(pathMatch[1]!);
        } catch {
          return null;
        }
        return verifyShareCookie(request, origin, decoded);
      }
      if (
        request.headers.upgrade ||
        (request.method !== "GET" && request.method !== "HEAD") ||
        url.pathname === "/" ||
        url.pathname.endsWith(".html") ||
        url.pathname === "/api" ||
        (url.pathname.startsWith("/api/") && url.pathname !== "/api/auth/status")
      ) {
        return null;
      }
      const prefix = shareCookiePrefix(origin);
      const rawCookies = request.headers.cookie;
      if (!rawCookies) return null;
      for (const part of rawCookies.split(";")) {
        const trimmed = part.trim();
        if (!trimmed.startsWith(prefix)) continue;
        const eq = trimmed.indexOf("=", prefix.length);
        if (eq === -1) continue;
        const rawShareId = trimmed.slice(prefix.length, eq);
        const token = trimmed.slice(eq + 1);
        if (!SHARE_ID_PATTERN.test(rawShareId) || !token) continue;
        const peer = await verifyShareToken(origin, rawShareId as ShareId, token);
        if (peer) return peer;
      }
      return null;
    },

    async handleRequest(request, response, origin) {
      const url = new URL(request.url ?? "/", "http://localhost");
      if ((request.method === "GET" || request.method === "HEAD") && !request.headers.upgrade) {
        const match = SHARE_DOCUMENT_PATTERN.exec(url.pathname);
        if (!match) return false;
        if (origin && (await verifyShareCookie(request, origin, match[1]!))) {
          return false;
        }
        const html = renderShareBootstrapHtml(match[1]!);
        response
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "content-security-policy": SHARE_BOOTSTRAP_CSP,
          })
          .end(request.method === "HEAD" ? undefined : html);
        return true;
      }

      const isRedeem = url.pathname === "/api/auth/share" && request.method === "POST";
      const isLogout = url.pathname === "/api/auth/share/logout" && request.method === "POST";
      if (!isRedeem && !isLogout) return false;

      response.setHeader("cache-control", "no-store");
      response.setHeader("referrer-policy", "no-referrer");
      response.setHeader("content-type", "application/json; charset=utf-8");
      if (!origin) {
        response.writeHead(403).end(JSON.stringify({ ok: false, error: "Forbidden" }));
        return true;
      }

      if (isLogout) {
        let rawShareId = url.searchParams.get("share") ?? "";
        if (!rawShareId) {
          try {
            const body = await readJsonBody(request);
            if (
              body !== null &&
              typeof body === "object" &&
              "shareId" in body &&
              typeof body.shareId === "string"
            ) {
              rawShareId = body.shareId.trim();
            }
          } catch {
            response.writeHead(400).end(JSON.stringify({ ok: false, error: "Invalid request" }));
            return true;
          }
        }
        if (!SHARE_ID_PATTERN.test(rawShareId)) {
          response.writeHead(400).end(JSON.stringify({ ok: false, error: "Invalid shareId" }));
          return true;
        }
        const shareId = rawShareId as ShareId;
        const name = `${shareCookiePrefix(origin)}${shareId}`;
        const existing = readCookieValue(request, name);
        if (existing) await sessions.revoke(existing, origin.origin, `share:${shareId}`);
        response.setHeader(
          "set-cookie",
          `${name}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${shareCookieAttributes(origin)}`,
        );
        response.end(JSON.stringify({ ok: true }));
        return true;
      }

      let rawShareId = "";
      let secret = "";
      try {
        const body = await readJsonBody(request);
        if (body !== null && typeof body === "object") {
          if ("shareId" in body && typeof body.shareId === "string") {
            rawShareId = body.shareId.trim();
          }
          if ("secret" in body && typeof body.secret === "string") {
            secret = body.secret.trim();
          }
        }
      } catch {
        response.writeHead(400).end(JSON.stringify({ ok: false, error: "Invalid request" }));
        return true;
      }

      if (!SHARE_ID_PATTERN.test(rawShareId) || !secret) {
        response
          .writeHead(400)
          .end(JSON.stringify({ ok: false, error: "Invalid share credentials" }));
        return true;
      }

      const shareId = rawShareId as ShareId;
      if (!shares.verify(shareId, secret)) {
        response
          .writeHead(401)
          .end(JSON.stringify({ ok: false, error: "Invalid or expired share link" }));
        return true;
      }

      const scope = `share:${shareId}`;
      const name = `${shareCookiePrefix(origin)}${shareId}`;
      const previous = readCookieValue(request, name);
      if (previous) await sessions.revoke(previous, origin.origin, scope);
      const session = await sessions.create(origin.origin, scope);
      const maxAge = Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000));
      response.setHeader(
        "set-cookie",
        `${name}=${session.id}; Max-Age=${maxAge}; Expires=${new Date(session.expiresAt).toUTCString()}${shareCookieAttributes(origin)}`,
      );
      response.end(JSON.stringify({ ok: true, shareId, expiresAt: session.expiresAt }));
      return true;
    },
  };
}
