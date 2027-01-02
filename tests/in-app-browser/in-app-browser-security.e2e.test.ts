import crypto from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ref } from "reactivity";
import { describe, expect, it } from "vite-plus/test";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";
import { createJsRewriteCache } from "../../packages/browser-ast/src/index.ts";
import { importChromeCookies, importFirefoxCookies } from "../../packages/browser-auth/src/chrome-importer.ts";
import { BrowserAuthService } from "../../packages/browser-auth/src/index.ts";
import { BrowserAutofillService } from "../../packages/browser-auth/src/ui/autofill-client.ts";
import { BrowserAxService } from "../../packages/browser-ax/src/index.ts";
import { instrumentEvalTimeout } from "../../packages/browser-ast/src/index.ts";
import { BrowserCookieService } from "../../packages/browser-cookie/src/index.ts";
import {
  BrowserProxyConfigToken,
  BrowserProxyService,
  BrowserSessionManager,
} from "../../packages/browser-proxy/src/index.ts";
import { BrowserSession } from "../../packages/browser-proxy/src/contract.ts";
import type { BrowserDialogEvent, EvalResult } from "../../packages/browser-proxy/src/contract.ts";
import {
  decodeOriginInfo,
  encodeOrigin,
  toProxyUrl,
} from "../../packages/browser-proxy/src/origin-codec.ts";
import {
  buildProxyBoundaryCsp,
  computePartitionTag,
  rewriteCsp,
  rewriteHtml,
  rewriteRequestHeaders,
  rewriteResponseHeaders,
} from "../../packages/browser-proxy/src/rewriters.ts";
import { useBrowserProxyRpcHandlers } from "../../packages/browser-proxy/src/setups.ts";
import { UiBrowserService, useBrowserSession } from "../../packages/browser-proxy/src/ui/session.ts";
import { createDescriptor, inject, Scope, useServices } from "../../packages/di/src/index.ts";
import { RpcClientService, RpcServerService } from "../../packages/rpc/src/index.ts";
import { SecretStorageService } from "../../packages/secret-storage/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { RootServerTransport, ServerTransport, TransportClient } from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test") as typeof import("@playwright/test");

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

function rawHttpRequest(opts: {
  readonly port: number;
  readonly hostHeader: string;
  readonly path?: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: opts.port,
        path: opts.path ?? "/",
        method: opts.method ?? "GET",
        headers: { Host: opts.hostHeader, ...(opts.headers ?? {}) },
        timeout: 5000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function rawWsHandshakeStatus(opts: {
  readonly port: number;
  readonly hostHeader: string;
  readonly path?: string;
  readonly origin?: string;
}): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port: opts.port });
    let buf = "";
    let settled = false;
    const done = (status: number) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(status);
    };
    socket.setTimeout(3000, () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error("WS handshake timeout"));
      }
    });
    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    socket.on("connect", () => {
      const wsKey = crypto.randomBytes(16).toString("base64");
      const lines = [
        `GET ${opts.path ?? "/ws"} HTTP/1.1`,
        `Host: ${opts.hostHeader}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${wsKey}`,
        "Sec-WebSocket-Version: 13",
      ];
      if (opts.origin !== undefined) lines.push(`Origin: ${opts.origin}`);
      lines.push("", "");
      socket.write(lines.join("\r\n"));
    });
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lineEnd = buf.indexOf("\r\n");
      if (lineEnd !== -1) {
        const statusLine = buf.slice(0, lineEnd);
        const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
        done(match ? Number(match[1]) : 0);
      }
    });
    socket.on("close", () => done(0));
  });
}

describe("in-app-browser security hardening E2E", () => {
  it("keeps partitioned cookies scoped across proxy requests, document access and SQLite recovery", async () => {
    const dir = createTempDir("browser-partitions-");
    const dbPath = join(dir, "store.db");
    const open = async () => {
      const scope = Scope.createRoot();
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "chips", key: new Uint8Array(32).fill(3) }));
      scope.provide(BrowserCookieService);
      await scope.ready();
      return scope;
    };
    const close = async (scope: Scope) => {
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
    };
    const targetOrigin = "https://widget.example";
    const hostOrigin = "http://localhost:2233";
    const context = (siteOrigin: string) => {
      const origin = toProxyUrl(siteOrigin, null, 1234);
      const { cookiePartitionTag } = rewriteRequestHeaders({ origin }, { hostOrigin, targetOrigin });
      expect(cookiePartitionTag).toBe(computePartitionTag(siteOrigin));
      return { siteOrigin, partitionTag: cookiePartitionTag };
    };
    expect(rewriteRequestHeaders({ origin: "https://a.example" }, {
      hostOrigin, targetOrigin,
    }).cookiePartitionTag).toBeUndefined();
    const a = context("https://a.example");
    const b = context("https://b.example");
    const thirdParty = toProxyUrl(targetOrigin, null, 1234, "http:", undefined, a.partitionTag);
    expect(rewriteRequestHeaders({ origin: thirdParty }, {
      hostOrigin, targetOrigin, partitionTag: b.partitionTag,
    }).cookiePartitionTag).toBe(a.partitionTag);
    const attrs = "; Secure; SameSite=None; Partitioned; Path=/";
    let scope = await open();
    try {
      const jar = scope.get(BrowserCookieService);
      jar.setFromResponse(targetOrigin, ["id=one" + attrs], a);
      expect(jar.setFromClient(targetOrigin, "id=two" + attrs, b)).toBe(true);
      expect(jar.setFromClient(targetOrigin, "id=unknown" + attrs)).toBe(false);
      expect(jar.setFromClient(targetOrigin, "id=bad; Partitioned", a)).toBe(false);
      jar.setFromResponse(targetOrigin, ["first=private; SameSite=Strict; Secure"]);
      expect(jar.getClientCookies(targetOrigin, a).map(c => c.value)).toEqual(["one"]);
      expect(jar.getCookieHeader(targetOrigin, b)).toBe("id=two");
      expect(jar.getCookieHeader(targetOrigin)).toBe("first=private");
      jar.setFromResponse(targetOrigin, ["legacy=unscoped; Secure; SameSite=None"]);
      scope.get(SqliteService).write(
        "UPDATE browser_cookies SET key = 'widget.example|1|/|legacy' WHERE name = 'legacy'",
      );
      await close(scope);
      scope = await open();
      const recovered = scope.get(BrowserCookieService);
      expect(recovered.getCookieHeader(targetOrigin)).toBe("first=private");
      expect(recovered.getCookieHeader(targetOrigin, a)).toBe("id=one");
      recovered.setFromResponse(targetOrigin, ["id=" + attrs + "; Max-Age=0"], a);
      expect(recovered.getCookieHeader(targetOrigin, a)).toBe("");
      recovered.setFromResponse(targetOrigin, ["id=again" + attrs], a);
      recovered.clear("widget.example", a);
      expect(recovered.getCookieHeader(targetOrigin, a)).toBe("");
      expect(recovered.getCookieHeader(targetOrigin, b)).toBe("id=two");
      expect(recovered.getClientCookies(targetOrigin, b).map(c => c.value)).toEqual(["two"]);
    } finally {
      await close(scope);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not flatten browser profile partitions into the shared cookie jar", () => {
    const profileDir = createTempDir("browser-cookie-import-");
    try {
      const chrome = new DatabaseSync(join(profileDir, "Cookies"));
      chrome.exec(`
        CREATE TABLE cookies(host_key, name, value, encrypted_value, path, expires_utc,
          is_secure, is_httponly, samesite, has_expires, top_frame_site_key);
        INSERT INTO cookies VALUES
          ('example.com', 'regular', 'a', NULL, '/', 0, 1, 0, 0, 0, ''),
          ('example.com', 'scoped', 'b', NULL, '/', 0, 1, 0, 0, 0, 'https://a.example');
      `);
      chrome.close();
      const firefox = new DatabaseSync(join(profileDir, "cookies.sqlite"));
      firefox.exec(`
        CREATE TABLE moz_cookies(host, name, value, path, expiry, isSecure, isHttpOnly, sameSite, originAttributes);
        INSERT INTO moz_cookies VALUES
          ('example.com', 'regular', 'a', '/', 0, 1, 0, 0, ''),
          ('example.com', 'scoped', 'b', '/', 0, 1, 0, 0, '^userContextId=1');
      `);
      firefox.close();
      expect(importChromeCookies({ profileDir, password: Buffer.alloc(16) }).map(c => c.name)).toEqual(["regular"]);
      expect(importFirefoxCookies({ profileDir }).map(c => c.name)).toEqual(["regular"]);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("enforces private PSL in cookies and strict scheme+origin matching in BrowserAuthService", async () => {
    const dir = createTempDir("in-app-browser-sec-psl-");
    const dbPath = join(dir, "store.db");
    const scope = Scope.createRoot();
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-psl", key: new Uint8Array(32).fill(7) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserAuthService));
      await scope.ready();

      const cookies = scope.get(BrowserCookieService);
      const auth = scope.get(BrowserAuthService);

      // Private PSL suffix (github.io) must not accept domain-wide cookies
      cookies.setFromResponse("https://evil.github.io/", [
        "tossed=1; Domain=github.io; Path=/",
        "evil_host=1; Path=/",
      ]);
      expect(cookies.getCookieHeader("https://victim.github.io/")).toBe("");

      // Cross-tenant private PSL subdomains must be treated as cross-site for SameSite
      cookies.setFromResponse("https://victim.github.io/", [
        "strict_tok=s1; Path=/; Secure; SameSite=Strict",
        "lax_tok=l1; Path=/; Secure; SameSite=Lax",
      ]);
      expect(
        cookies.getCookieHeader("https://victim.github.io/api", {
          siteOrigin: "https://evil.github.io",
          isTopLevelNavigation: false,
          method: "GET",
        }),
      ).toBe("");
      expect(
        cookies.getCookieHeader("https://victim.github.io/api", {
          siteOrigin: "https://evil.github.io",
          isTopLevelNavigation: true,
          method: "POST",
        }),
      ).toBe("");

      const secureUrl = "https://account.example.com/login";
      const plainUrl = "http://account.example.com/login";
      cookies.setFromResponse(secureUrl, ["sid=original; Path=/login; Secure"]);
      cookies.setFromResponse(plainUrl, [
        "other=unsafe; Secure",
        "sid=overwritten; Path=/login",
        "sid=shadow; Domain=example.com; Path=/login/details",
        "sid=deleted; Path=/login; Max-Age=0",
      ]);
      expect(cookies.setFromClient(plainUrl, "sid=changed; Path=/login")).toBe(false);
      expect(cookies.getCookieHeader(secureUrl + "/details")).toBe("sid=original");
      expect(cookies.getCookieHeader(plainUrl)).toBe("");
      expect(cookies.setFromClient(plainUrl, "sid=allowed; Path=/other")).toBe(true);
      cookies.setFromResponse(secureUrl, ["sid=renewed; Path=/login; Secure"]);
      expect(cookies.getCookieHeader(secureUrl)).toBe("sid=renewed");

      // BrowserAuthService must enforce exact origin (scheme + hostname + port)
      const saved = auth.saveCredential({
        origin: "https://app.example.com",
        username: "alice",
        password: "secret-https-password",
      });
      expect(auth.listCredentials("https://app.example.com")).toHaveLength(1);
      expect(auth.listCredentials("http://app.example.com")).toEqual([]);
      expect(auth.listCredentials("https://sub.example.com")).toEqual([]);
      expect(auth.listCredentials("https://app.example.com:8443")).toEqual([]);
      expect(auth.getCredential(saved.id, "http://app.example.com")).toBeNull();
      expect(auth.getCredential(saved.id, "https://sub.example.com")).toBeNull();
      expect(auth.getCredential(saved.id, "https://app.example.com")?.password).toBe("secret-https-password");
    } finally {
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces SameSite/FetchMetadata, CORS, CORP/OAC, Clear-Site-Data, Mixed Content, SRI, localhost encoding, and CSWSH", async () => {
    const dir = createTempDir("in-app-browser-sec-http-");
    const dbPath = join(dir, "store.db");

    const goodCss = "body { --sri-ok: yes; }";
    const cssHash = "sha256-" + crypto.createHash("sha256").update(goodCss).digest("base64");
    const goodJs = "window.goodCount = (window.goodCount || 0) + 1; window.goodHost = location.hostname;";
    const goodHash = `sha256-${crypto.createHash("sha256").update(goodJs, "utf8").digest("base64")}`;
    const tamperedJs = "window.badLoaded = true;";
    const expectedOtherHash = `sha256-${crypto.createHash("sha256").update("console.log('original');", "utf8").digest("base64")}`;

    let lastSeenHeaders: http.IncomingHttpHeaders = {};
    const { port: upPort, url: upOrigin } = await createHttpFixtureServer((req, res) => {
      lastSeenHeaders = { ...req.headers };
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (u.pathname === "/echo") {
        res.writeHead(200, {
          "content-type": "application/json",
          "set-cookie": "pub_tok=abc; Path=/",
          "cross-origin-resource-policy": "same-origin",
        });
        res.end(
          JSON.stringify({
            cookie: req.headers.cookie || "",
            secFetchSite: req.headers["sec-fetch-site"] || "",
            secFetchDest: req.headers["sec-fetch-dest"] || "",
          }),
        );
        return;
      }
      if (u.pathname === "/cors-wild-creds") {
        res.writeHead(200, {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
          "access-control-allow-credentials": "true",
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (u.pathname === "/logout") {
        res.writeHead(200, {
          "content-type": "text/plain",
          "clear-site-data": '"cookies", "storage"',
        });
        res.end("logged out");
        return;
      }
      if (u.pathname === "/sri-page") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html><head>` +
            `<link rel="stylesheet" href="/good.css" integrity="${cssHash}">` +
            `<link rel="stylesheet" href="/bad.css" integrity="${cssHash}">` +
            `<script src="/good.js" integrity="${goodHash}"></script>` +
            `<script src="/good.js" integrity="${expectedOtherHash}"></script>` +
            `<script src="/redirect.js?key=a%2Fb" integrity="${goodHash}"></script>` +
            `<script src="/tampered.js" integrity="${expectedOtherHash}"></script>` +
            `</head><body>ok</body></html>`,
        );
        return;
      }
      if (req.url === "/redirect.js?key=a%2Fb") {
        res.writeHead(302, { location: "/good.js" });
        res.end();
        return;
      }
      if (req.url === "/good.css" || req.url === "/bad.css") {
        res.writeHead(200, { "content-type": "text/css" });
        res.end(req.url === "/good.css" ? goodCss : "body { --sri-ok: no; }");
        return;
      }
      if (req.url === "/good.js") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(goodJs);
        return;
      }
      if (u.pathname === "/tampered.js") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(tamperedJs);
        return;
      }
      if (u.pathname === "/doc.svg") {
        res.writeHead(200, {
          "content-type": "image/svg+xml",
          "x-frame-options": "DENY",
        });
        res.end(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`);
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
    let sriPage = "";
    const { port: hostPort } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end('<iframe src="' + sriPage + '"></iframe>');
    });
    const hostOrigin = "http://host.proxy.localhost:" + hostPort;


    const scope = Scope.createRoot();
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-http", key: new Uint8Array(32).fill(3) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const cookies = scope.get(BrowserCookieService);
      const proxyPort = proxy.port.value;
      const nonce = proxy.getSessionNonce();
      const upHostHeader = `${encodeOrigin(upOrigin)}.${nonce}.proxy.localhost:${proxyPort}`;
      const evilHttpProxyOrigin = `http://${encodeOrigin("http://evil.example")}.${nonce}.proxy.localhost:${proxyPort}`;
      const evilHttpsProxyOrigin = `http://${encodeOrigin("https://evil.example")}.${nonce}.proxy.localhost:${proxyPort}`;

      // toProxyUrl must encode localhost/127.0.0.1 instead of bypassing the proxy
      const encodedLocal = toProxyUrl("http://127.0.0.1:9222/json", null, proxyPort, "http:", nonce);
      expect(encodedLocal).toContain(`.${nonce}.proxy.localhost:${proxyPort}/json`);

      // Seed Lax & Strict cookies for upstream
      cookies.setFromResponse(`${upOrigin}/`, [
        "lax_sid=lax123; Path=/; HttpOnly; SameSite=Lax",
        "strict_sid=strict456; Path=/; HttpOnly; SameSite=Strict",
      ]);

      // 1. Cross-site POST must NOT receive SameSite=Lax or Strict cookies
      const crossPost = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/echo",
        method: "POST",
        headers: {
          Origin: evilHttpProxyOrigin,
          "sec-fetch-site": "same-site",
          "sec-fetch-dest": "iframe",
        },
        body: "a=1",
      });
      const crossPostBody = JSON.parse(crossPost.body) as { cookie: string; secFetchSite: string; secFetchDest: string };
      expect(crossPostBody.cookie).toBe("");
      expect(crossPostBody.secFetchSite).toBe("cross-site");
      // Non-host iframe must NOT be rewritten to document
      expect(crossPostBody.secFetchDest).toBe("iframe");
      // Cross-origin response must NOT leak x-proxy-set-cookie or expose it via CORS
      expect(crossPost.headers["x-proxy-set-cookie"]).toBeUndefined();
      expect(String(crossPost.headers["access-control-expose-headers"] ?? "")).not.toContain("x-proxy-set-cookie");
      // Upstream CORP: same-origin must be preserved (not overwritten to cross-origin)
      expect(crossPost.headers["cross-origin-resource-policy"]).toBe("same-origin");

      // 2. Origin: null (sandboxed iframe) must be treated as cross-site, NOT "none"
      const nullOriginRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/echo",
        method: "POST",
        headers: {
          Origin: "null",
          "sec-fetch-site": "cross-site",
          "sec-fetch-dest": "empty",
        },
        body: "b=2",
      });
      const nullOriginBody = JSON.parse(nullOriginRes.body) as { cookie: string; secFetchSite: string };
      expect(nullOriginBody.cookie).toBe("");
      expect(nullOriginBody.secFetchSite).toBe("cross-site");

      // 3. Cross-site no-referrer browser subresource request (missing Origin & Referer, sec-fetch-site: same-site) must fail closed
      const noRefRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/echo",
        method: "GET",
        headers: {
          "sec-fetch-site": "same-site",
          "sec-fetch-dest": "empty",
        },
      });
      const noRefBody = JSON.parse(noRefRes.body) as { cookie: string; secFetchSite: string };
      expect(noRefBody.cookie).toBe("");
      expect(noRefBody.secFetchSite).toBe("cross-site");

      // 4. Host-initiated navigation (Referer === hostOrigin) gets SameSite cookies + document dest
      const hostNavRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/echo",
        method: "GET",
        headers: {
          Referer: `${hostOrigin}/`,
          "sec-fetch-site": "cross-site",
          "sec-fetch-dest": "iframe",
        },
      });
      const hostNavBody = JSON.parse(hostNavRes.body) as { cookie: string; secFetchSite: string; secFetchDest: string };
      expect(hostNavBody.cookie).toContain("lax_sid=lax123");
      expect(hostNavBody.cookie).toContain("strict_sid=strict456");
      expect(hostNavBody.secFetchSite).toBe("none");
      expect(hostNavBody.secFetchDest).toBe("document");
      expect(hostNavRes.headers["origin-agent-cluster"]).toBe("?1");
      expect(hostNavRes.headers["x-proxy-set-cookie"]).toBeTruthy();

      // 5. ACAO: * + ACAC: true must NOT reflect reqOrigin
      const corsWild = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/cors-wild-creds",
        method: "GET",
        headers: { Origin: evilHttpProxyOrigin },
      });
      expect(corsWild.headers["access-control-allow-origin"]).toBe("*");

      // 6. Active Mixed Content (https initiator -> http script) must be blocked with 403
      const mixedRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/good.js",
        method: "GET",
        headers: {
          Referer: `${evilHttpsProxyOrigin}/page`,
          "sec-fetch-dest": "script",
        },
      });
      expect(mixedRes.status).toBe(403);
      expect(mixedRes.body).toContain("Mixed content blocked");

      // 7. Chromium must enforce independent integrity checks, even on a shared URL.
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage();
        sriPage = proxy.toProxyUrl(upOrigin + "/sri-page");
        await page.goto(hostOrigin + "/");
        const frame = page.frames()[1]!;
        expect(await frame.evaluate(() => Reflect.get(window, "goodCount"))).toBe(2);
        expect(await frame.evaluate(() => Reflect.get(window, "badLoaded"))).toBeUndefined();
        expect(await frame.evaluate(() => getComputedStyle(document.body).getPropertyValue("--sri-ok").trim())).toBe("yes");
        const results = await frame.evaluate(async ({ goodHash, expectedOtherHash }) => {
          async function load(hash: string, attribute: boolean) {
            const script = document.createElement("script");
            if (!attribute) script.src = "/good.js";
            if (attribute) script.setAttribute("integrity", hash);
            else script.integrity = hash;
            if (attribute) script.src = "/good.js";
            return new Promise<boolean>((resolve) => {
              script.onload = () => resolve(true);
              script.onerror = () => resolve(false);
              document.head.append(script);
            });
          }
          return [await load(expectedOtherHash, false), await load(expectedOtherHash, true), await load(goodHash, true), await load(goodHash, false)];
        }, { goodHash, expectedOtherHash });
        expect(results).toEqual([false, false, true, true]);
      } finally {
        await browser.close();
      }

      // 8. SVG loaded via <object> still preserves X-Frame-Options -> frame-ancestors
      const svgRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/doc.svg",
        headers: { "sec-fetch-dest": "object", "sec-fetch-site": "same-origin" },
      });
      expect(svgRes.status).toBe(200);
      expect(String(svgRes.headers["content-security-policy"] ?? "")).toContain(`frame-ancestors ${hostOrigin}`);

      // 9. Plaintext upstreams cannot use the proxy's trusted localhost context to clear site data.
      cookies.setFromResponse("https://127.0.0.1/", ["secure_sid=kept; Secure; HttpOnly"]);
      const logoutRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/logout",
        headers: { "sec-fetch-site": "same-origin" },
      });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers["clear-site-data"]).toBeUndefined();
      expect(cookies.getCookieHeader("https://127.0.0.1/")).toContain("secure_sid=kept");

      // 10. CSWSH: WebSocket upgrade without Origin, with Origin: null, or with bad nonce must be 403
      expect(await rawWsHandshakeStatus({ port: proxyPort, hostHeader: upHostHeader })).toBe(403);
      expect(await rawWsHandshakeStatus({ port: proxyPort, hostHeader: upHostHeader, origin: "null" })).toBe(403);
      expect(
        await rawWsHandshakeStatus({
          port: proxyPort,
          hostHeader: upHostHeader,
          origin: `http://${encodeOrigin(upOrigin)}.s-00000000000000000000000000000000.proxy.localhost:${proxyPort}`,
        }),
      ).toBe(403);

      // 11. hostOrigin port (initial & dynamically registered) is automatically blocked by SSRF policy
      const hostSelfSsrf = await rawHttpRequest({
        port: proxyPort,
        hostHeader: `${encodeOrigin(hostOrigin)}.${nonce}.proxy.localhost:${proxyPort}`,
        path: "/",
      });
      expect(hostSelfSsrf.status).toBe(403);

      proxy.registerHostOrigin("http://localhost:5173");
      const dynHostSsrf = await rawHttpRequest({
        port: proxyPort,
        hostHeader: `${encodeOrigin("http://127.0.0.1:5173")}.${nonce}.proxy.localhost:${proxyPort}`,
        path: "/",
      });
      expect(dynHostSsrf.status).toBe(403);

      expect(lastSeenHeaders).toBeDefined();
    } finally {
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks address bar spoofing, port hijacking, and cross-frame relay in useBrowserSession", async () => {
    const dir = createTempDir("in-app-browser-sec-ui-");
    const dbPath = join(dir, "store.db");
    const scope = Scope.createRoot();
    const listeners = new Set<(event: MessageEvent) => void>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = {
        addEventListener(type: string, fn: (event: MessageEvent) => void) {
          if (type === "message") listeners.add(fn);
        },
        removeEventListener(type: string, fn: (event: MessageEvent) => void) {
          if (type === "message") listeners.delete(fn);
        },
      };

      class WiredDirectTransportClient extends DirectTransportClient {
        constructor() {
          super(inject(ServerTransport));
        }
      }

      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-ui", key: new Uint8Array(32).fill(11) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserProxyConfigToken, { port: 0 }));
      scope.provide(createDescriptor(BrowserProxyService));
      scope.provide(ServerTransport, RootServerTransport);
      scope.provide(RpcServerService);
      scope.provide(TransportClient, WiredDirectTransportClient);
      scope.provide(RpcClientService);
      scope.provide(UiBrowserService);
      scope.setup(() => {
        useBrowserProxyRpcHandlers();
      });
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const proxyPort = proxy.port.value;
      const nonce = proxy.getSessionNonce();
      const evilOrigin = `http://${encodeOrigin("https://evil.example")}.${nonce}.proxy.localhost:${proxyPort}`;

      const childWin = { parent: null as unknown, length: 0 };
      const topIframeWin: Record<PropertyKey, unknown> = { length: 1, 0: childWin };
      childWin.parent = topIframeWin;

      const openedUrls: string[] = [];
      const session = scope.run(() =>
        useBrowserSession({ id: "sec-ui-session", onOpenUrl: (u) => openedUrls.push(u) }),
      );
      session.attachIframe({ contentWindow: topIframeWin } as unknown as HTMLIFrameElement);

      // Wait for sessionInfo() prefetch
      await new Promise((r) => setTimeout(r, 30));

      const dispatchMsg = (event: Partial<MessageEvent>) => {
        for (const fn of listeners) fn(event as MessageEvent);
      };

      // 1. Legitimate URL update for evil.example succeeds
      dispatchMsg({
        origin: evilOrigin,
        source: topIframeWin as unknown as MessageEventSource,
        data: { type: "__proxy_url_change", url: "https://evil.example/login", title: "Evil" },
      });
      expect(session.url.value).toBe("https://evil.example/login");

      // 2. Spoofed URL update claiming https://github.com/login from evil.example origin MUST be ignored
      dispatchMsg({
        origin: evilOrigin,
        source: topIframeWin as unknown as MessageEventSource,
        data: { type: "__proxy_url_change", url: "https://github.com/login", title: "GitHub" },
      });
      expect(session.url.value).toBe("https://evil.example/login");
      expect(session.title.value).toBe("Evil");

      // 3. Forged __proxy_frame_register without valid server-minted regToken MUST be rejected
      const fakeChannel = new MessageChannel();
      dispatchMsg({
        origin: evilOrigin,
        source: topIframeWin as unknown as MessageEventSource,
        ports: [fakeChannel.port2],
        data: { type: "__proxy_frame_register", regToken: "forged-token" },
      });
      await new Promise((r) => setTimeout(r, 30));
      await expect(session.eval("1+1", { timeoutMs: 200 })).rejects.toThrow(/No active proxied frame channel/);
      fakeChannel.port1.close();
      fakeChannel.port2.close();

      const other = scope.run(() => useBrowserSession({ id: "another-tab" }));
      const otherWindow = {} as Window;
      other.attachIframe({ contentWindow: otherWindow } as HTMLIFrameElement);
      const channel = new MessageChannel();
      try {
        channel.port1.onmessage = ({ data }) => {
          channel.port1.postMessage({
            type: "__proxy_eval_result",
            requestId: data.requestId,
            ok: true,
            value: 2,
          });
        };
        dispatchMsg({
          origin: evilOrigin,
          source: otherWindow,
          ports: [channel.port2],
          data: { type: "__proxy_frame_register", regToken: proxy["mintFrameToken"](evilOrigin) },
        });
        await expect(other.eval("1+1", { timeoutMs: 500 })).resolves.toEqual({
          ok: true,
          value: 2,
        });
      } finally {
        channel.port1.close();
        channel.port2.close();
      }

      // 4. __proxy_open_url only accepts http:/https: from verified top frame (blocks javascript:)
      // and rate-limits burst loops so malicious pages cannot flood Harness with tabs
      for (const url of ["javascript:alert(1)", "https://guest:demo@docs.example.com/"]) {
        dispatchMsg({
          origin: evilOrigin,
          source: topIframeWin as unknown as MessageEventSource,
          data: { type: "__proxy_open_url", url },
        });
      }
      expect(openedUrls).toEqual([]);
      for (let i = 0; i < 20; i++) {
        dispatchMsg({
          origin: evilOrigin,
          source: topIframeWin as unknown as MessageEventSource,
          data: { type: "__proxy_open_url", url: `https://docs.example.com/guide-${i}` },
        });
      }
      expect(openedUrls).toEqual(["https://docs.example.com/guide-0"]);

      expect(session.agentGrant.value).toBeUndefined();
      session.allowAgentControl();
      const grant = session.agentGrant.value;
      const tracked = scope.get(UiBrowserService).sessions.value[0] as typeof session;
      expect(tracked.agentGrant.value).toBe(grant);
      expect(grant).toBeTruthy();
      session.setAgentActivity({ label: "Agent navigating" });
      const waiting = session.eval("1");
      const queued = session.navigate("https://next.example/");
      session.takeOverControl();
      expect(session.agentGrant.value).toBeNull();
      expect(session.agentActivity.value).toBeNull();
      session.allowAgentControl();
      expect(session.agentGrant.value).not.toBe(grant);
      await expect(waiting).rejects.toThrow(/revoked/);
      await queued;
      expect(session.url.value).toBe("https://evil.example/login");
      session.takeOverControl();
      session.attachIframe(null);
      await session.navigate("https://manual.example/");
      expect(session.url.value).toBe("https://manual.example/");
    } finally {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks AST pruning bypasses, isTrusted forgery, cookie tossing, preludeNonce theft, HTML5 script breakout, cross-origin autofill, and auto-confirm in real Chromium", async () => {
    const dir = createTempDir("in-app-browser-sec-chromium-");
    const dbPath = join(dir, "store.db");

    const pageHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Security Hardening Target</title></head>
<body>
  <form id="evil-form" action="https://evil-exfil.example/steal" method="POST">
    <input id="evil-user" name="username" type="text" />
    <input id="evil-pass" name="password" type="password" />
  </form>
  <form id="safe-form" action="/login" method="POST">
    <input id="safe-user" name="username" type="text" />
    <input id="safe-pass" name="password" type="password" />
  </form>
  <script nonce="site-nonce-1">
    window.__stolenNonce = null;
    const origNonceDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "nonce");
    Object.defineProperty(HTMLElement.prototype, "nonce", {
      configurable: true,
      get() { return origNonceDesc && origNonceDesc.get ? origNonceDesc.get.call(this) : ""; },
      set(v) {
        window.__stolenNonce = v;
        if (origNonceDesc && origNonceDesc.set) origNonceDesc.set.call(this, v);
      },
    });
    window.eval = () => "HIJACKED_EVAL";
    let toctouCalls = 0;
    const toctouKey = { toString() { return toctouCalls++ === 0 ? "harmless" : "top"; } };
    const toctouVal = window[toctouKey];
    window.__guestAstChecks = {
      arrTopEqSelf: window[["top"]] === window,
      objTopEqSelf: window[{ toString() { return "top"; } }] === window,
      toctouTopEqSelf: toctouVal === undefined,
      toctouKeyCalls: toctouCalls,
      arrLocHost: window[["location"]].hostname,
    };
  </script>
</body>
</html>`;

    const { url: mockOrigin } = await createHttpFixtureServer((req, res) => {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'self'; script-src 'nonce-site-nonce-1'; frame-ancestors 'none'",
      });
      res.end(pageHtml);
    });

    const hostHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Host</title></head>
<body>
  <iframe id="frame" referrerpolicy="origin" style="width:1280px;height:800px;border:0"
    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"></iframe>
  <script>
    const iframe = document.getElementById("frame");
    let currentProxyOrigin = "";
    let seq = 1;
    let mainPort = null;
    let lastRegToken = "";
    const pending = new Map();
    let readyResolvers = [];

    window.addEventListener("message", (event) => {
      if (currentProxyOrigin && event.origin !== currentProxyOrigin) return;
      const d = event.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "__proxy_frame_register" && event.ports && event.ports.length > 0) {
        if (event.source === iframe.contentWindow) {
          lastRegToken = String(d.regToken || "");
          mainPort = event.ports[0];
          mainPort.onmessage = (ev) => {
            const msg = ev.data;
            if (msg && msg.requestId && pending.has(msg.requestId)) {
              const entry = pending.get(msg.requestId);
              pending.delete(msg.requestId);
              clearTimeout(entry.timer);
              entry.resolve(msg);
            }
          };
          mainPort.start();
        }
        return;
      }
      if (event.source === iframe.contentWindow && d.type === "__proxy_ready") {
        const list = readyResolvers;
        readyResolvers = [];
        for (const fn of list) fn(d);
      }
    });

    function rpc(payload, timeoutMs = 4000) {
      return new Promise((resolve, reject) => {
        if (!mainPort) return reject(new Error("No mainPort"));
        const requestId = "r_" + Date.now() + "_" + (seq++);
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error("RPC timeout"));
        }, timeoutMs);
        pending.set(requestId, { resolve, reject, timer });
        mainPort.postMessage({ ...payload, requestId });
      });
    }

    window.__host = {
      async open(proxyUrl) {
        currentProxyOrigin = new URL(proxyUrl).origin;
        mainPort = null;
        lastRegToken = "";
        await new Promise((resolve) => {
          iframe.onload = () => resolve();
          iframe.src = proxyUrl;
        });
      },
      getRegToken() { return lastRegToken; },
      evalCode(code, args) {
        return args !== undefined
          ? rpc({ type: "__proxy_invoke_frame", code, args })
          : rpc({ type: "__proxy_eval", code });
      },
      ensureModule(moduleId, bundleCode) {
        return rpc({ type: "__proxy_ensure_module", moduleId, bundleCode });
      },
    };
  </script>
</body>
</html>`;

    const { port: hostPort } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(hostHtml);
    });
    const hostOrigin = `http://host.proxy.localhost:${hostPort}`;

    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-chromium", key: new Uint8Array(32).fill(12) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true, blockedPorts: [hostPort] },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      scope.provide(createDescriptor(BrowserSessionManager));
      scope.setup(() => {
        inject(BrowserSessionManager).hooks.setup.use((_, next) => {
          useServices([BrowserAxService, BrowserAutofillService]);
          next();
        });
      });
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const sessionManager = scope.get(BrowserSessionManager);
      const proxyPort = proxy.port.value;
      const nonce = proxy.getSessionNonce();
      // Include HTML5 script breakout payload in URL query string
      const proxiedUrl = `http://${encodeOrigin(mockOrigin)}.${nonce}.proxy.localhost:${proxyPort}/?x=%3C!--%3Cscript%3E&raw=<!--<script>`;
      const proxyOrigin = new URL(proxiedUrl).origin;

      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await page.goto(`${hostOrigin}/`, { waitUntil: "domcontentloaded" });
      await page.evaluate((u) => (window as unknown as { __host: { open(u: string): Promise<void> } }).__host.open(u), proxiedUrl);

      // Verify one-shot frameRegToken minted and valid once only for its bound proxyOrigin
      const regToken = await page.evaluate(() => (window as unknown as { __host: { getRegToken(): string } }).__host.getRegToken());
      expect(regToken.length).toBeGreaterThan(10);
      expect(proxy.consumeFrameToken(regToken, proxyOrigin)).toBe(true);
      expect(proxy.consumeFrameToken(regToken, proxyOrigin)).toBe(false);
      expect(proxy.consumeFrameToken("nonexistent", proxyOrigin)).toBe(false);

      class TestSession extends BrowserSession {
        readonly id = "sec-chromium-session";
        readonly url = ref(`${mockOrigin}/`);
        readonly title = ref("");
        readonly loading = ref(false);
        readonly dialogs = ref<readonly BrowserDialogEvent[]>([]);
        readonly pendingDialog = ref<BrowserDialogEvent | null>(null);
        readonly lastHttpStatus = ref<number | null>(null);
        async goBack(): Promise<void> {}
        async goForward(): Promise<void> {}
        async handleDialog(): Promise<BrowserDialogEvent | null> {
          return null;
        }
        async uploadFiles(): Promise<number> {
          return 0;
        }
        async getConsoleLogs() {
          return [];
        }
        consumeOpenedSessions(): readonly string[] {
          return [];
        }
        async navigate(u: string) {
          await page.evaluate((url) => (window as unknown as { __host: { open(u: string): Promise<void> } }).__host.open(url), u);
        }
        reload() {}
        async eval<T = unknown>(code: string, options?: { readonly args?: readonly unknown[] }): Promise<EvalResult<T>> {
          const res = await page.evaluate(
            ({ c, a }) => (window as unknown as { __host: { evalCode(c: string, a?: readonly unknown[]): Promise<EvalResult<T>> } }).__host.evalCode(c, a),
            { c: code, a: options?.args },
          );
          return { ok: Boolean(res.ok), value: res.value, error: res.error };
        }
        async ensureModule(id: string, code: string) {
          const res = await page.evaluate(
            ({ m, c }) => (window as unknown as { __host: { ensureModule(m: string, c: string): Promise<{ ok: boolean; error?: { message: string } }> } }).__host.ensureModule(m, c),
            { m: id, c: code },
          );
          if (!res.ok) throw new Error(res.error?.message || "ensureModule failed");
        }
        async screenshot() {
          return {
            mimeType: "image/jpeg" as const,
            data: "",
            width: 1,
            height: 1,
            url: this.url.value,
            title: this.title.value,
          };
        }
      }

      const sessionScope = sessionManager.createSession(new TestSession());
      await sessionScope.ready();
      const session = sessionScope.get(BrowserSession);
      const ax = sessionScope.get(BrowserAxService);
      const autofill = sessionScope.get(BrowserAutofillService);

      // 1. Strict CSP eval succeeds despite window.eval hijack AND does NOT leak preludeNonce to HTMLElement.prototype.nonce
      const checks = await session.eval<{
        arrTopEqSelf: boolean;
        objTopEqSelf: boolean;
        toctouTopEqSelf: boolean;
        toctouKeyCalls: number;
        arrLocHost: string;
        hasSeAdd: boolean;
        hasMarkFn: boolean;
        gwWritable: boolean;
        confirmDefault: boolean;
        promptDefault: string | null;
        tossedVisible: boolean;
        stolenNonce: string | null;
      }>(`(() => {
        const f = document.createElement("iframe");
        document.body.appendChild(f);
        try { window[0].document.cookie = "tossed=evil; Domain=proxy.localhost; Path=/"; } catch {}
        return {
          arrTopEqSelf: Boolean(window.__guestAstChecks?.arrTopEqSelf),
          objTopEqSelf: Boolean(window.__guestAstChecks?.objTopEqSelf),
          toctouTopEqSelf: Boolean(window.__guestAstChecks?.toctouTopEqSelf),
          toctouKeyCalls: Number(window.__guestAstChecks?.toctouKeyCalls ?? -1),
          arrLocHost: String(window.__guestAstChecks?.arrLocHost ?? ""),
          hasSeAdd: typeof window.$se?.add === "function",
          hasMarkFn: typeof window.markSyntheticEvent === "function",
          gwWritable: Boolean(Object.getOwnPropertyDescriptor(window, "$gw")?.writable),
          confirmDefault: window.confirm("Delete everything?"),
          promptDefault: window.prompt("Enter secret", "defaultVal"),
          tossedVisible: document.cookie.includes("tossed=evil"),
          stolenNonce: window.__stolenNonce,
        };
      })()`);

      expect(checks.ok).toBe(true);
      expect(checks.value?.arrTopEqSelf).toBe(true);
      expect(checks.value?.objTopEqSelf).toBe(true);
      expect(checks.value?.toctouTopEqSelf).toBe(true);
      expect(checks.value?.toctouKeyCalls).toBe(1);
      expect(checks.value?.arrLocHost).toBe("127.0.0.1");
      expect(checks.value?.hasSeAdd).toBe(false);
      expect(checks.value?.hasMarkFn).toBe(false);
      expect(checks.value?.gwWritable).toBe(false);
      expect(checks.value?.confirmDefault).toBe(false);
      expect(checks.value?.promptDefault).toBeNull();
      expect(checks.value?.tossedVisible).toBe(false);
      expect(checks.value?.stolenNonce).toBeNull();

      // 2. BrowserAxService works under strict CSP via private closure module registry (NOT exposed on window)
      const snap = await ax.observe();
      expect(snap.role).toBe("WebArea");
      const axGlobalCheck = await session.eval<boolean>(`typeof window.__harnessBrowserAx !== "undefined"`);
      expect(axGlobalCheck.ok).toBe(true);
      expect(axGlobalCheck.value).toBe(false);

      // 3. Autofill refuses cross-origin form.action (formIndex 0) and fills same-origin form (formIndex 1) via args
      const blockedFill = await autofill.fillLoginForm({
        username: "alice",
        password: "super-secret-password",
        formIndex: 0,
      });
      expect(blockedFill.filled).toBe(false);

      const safeFill = await autofill.fillLoginForm({
        username: "alice",
        password: "super-secret-password",
        formIndex: 1,
      });
      expect(safeFill.filled).toBe(true);
      expect(safeFill.usernameFilled).toBe(true);
      expect(safeFill.passwordFilled).toBe(true);

      const filledVals = await session.eval<{ evilPass: string; safeUser: string; safePass: string }>(
        `({ evilPass: document.getElementById("evil-pass").value, safeUser: document.getElementById("safe-user").value, safePass: document.getElementById("safe-pass").value })`,
      );
      expect(filledVals.value).toEqual({
        evilPass: "",
        safeUser: "alice",
        safePass: "super-secret-password",
      });

      // 4. Timeout-instrumented expressions, multi-statement scripts, and top-level await work under strict CSP nonce fallback
      const arrowMap = await session.eval<number[]>(
        instrumentEvalTimeout("[1,2,3].map(x => x * 2)", 5000),
      );
      expect(arrowMap.ok).toBe(true);
      expect(arrowMap.value).toEqual([2, 4, 6]);

      const fnMap = await session.eval<number[]>(
        instrumentEvalTimeout("[1,2,3].map(function(x){ return x + 1 })", 5000),
      );
      expect(fnMap.ok).toBe(true);
      expect(fnMap.value).toEqual([2, 3, 4]);

      const multiStmt = await session.eval<number>(
        instrumentEvalTimeout("let s = 0; for (let i = 1; i <= 4; i++) s += i; return s;", 5000),
      );
      expect(multiStmt.ok).toBe(true);
      expect(multiStmt.value).toBe(10);

      const topAwait = await session.eval<number[]>(
        instrumentEvalTimeout("await Promise.resolve([1,2].map(x => x * 3))", 5000),
      );
      expect(topAwait.ok).toBe(true);
      expect(topAwait.value).toEqual([3, 6]);

      await context.close();
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("enforces label-preserving wildcard CSP, two-pass meta CSP hashes, Sec-Fetch-Dest document block, HTTP hardening, passive mixed-content upgrade, and SQLite HSTS persistence", async () => {
    const dir = createTempDir("in-app-browser-sec-csp-");
    const dbPath = join(dir, "store.db");
    const nonce = "s-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const partTag = computePartitionTag("https://top-a.example");

    // 1. Label-preserving codec round-trips DNS hosts, custom ports, partition tags, and IPv6 b32 fallback
    expect(encodeOrigin("https://sub.cdn.example")).toBe("sub.cdn.example.s");
    expect(encodeOrigin("https://sub.cdn.example:8443")).toBe("sub.cdn.example.pt-8443.s");
    expect(encodeOrigin("http://127.0.0.1:8080")).toBe("127.0.0.1.pt-8080.h");
    expect(encodeOrigin("https://embed.example", partTag)).toBe(`embed.example.s.${partTag}`);
    expect(decodeOriginInfo(`embed.example.s.${partTag}`)).toEqual({
      origin: "https://embed.example",
      partitionTag: partTag,
    });
    const ipv6Enc = encodeOrigin("http://[::1]:8080");
    expect(ipv6Enc).toContain(".b32.h");
    expect(decodeOriginInfo(ipv6Enc)).toEqual({ origin: "http://[::1]:8080", partitionTag: null });

    // 2. Wildcard CSP keeps domain & scheme specificity instead of collapsing to *.<nonce>.proxy.localhost
    const rewrittenWildcardCsp = rewriteCsp(
      "script-src https://*.cdn.example https://api.example:8443; img-src https:; connect-src wss://*.ws.example",
      {
        targetOrigin: "https://app.example",
        proxyPort: 4567,
        hostOrigin: "http://localhost:2233",
        proxyScheme: "http:",
        sessionNonce: nonce,
      },
    );
    expect(rewrittenWildcardCsp).toContain(`http://*.cdn.example.s.${nonce}.proxy.localhost:4567`);
    expect(rewrittenWildcardCsp).toContain(`http://api.example.pt-8443.s.${nonce}.proxy.localhost:4567`);
    expect(rewrittenWildcardCsp).toContain(`img-src http://*.s.${nonce}.proxy.localhost:4567`);
    expect(rewrittenWildcardCsp).toContain(`ws://*.ws.example.s.${nonce}.proxy.localhost:4567`);
    expect(rewrittenWildcardCsp).not.toContain(`script-src http://*.${nonce}.proxy.localhost:4567`);

    // 2b. Unpartitioned boundary CSP frame-src/child-src/object-src must NOT allow global *.<nonce>
    const evilTopPart = computePartitionTag("https://evil.example");
    const evilBoundary = buildProxyBoundaryCsp({
      targetOrigin: "https://evil.example",
      proxyPort: 4567,
      hostOrigin: "http://localhost:2233",
      proxyScheme: "http:",
      sessionNonce: nonce,
      partitionTag: null,
      topSitePartitionTag: evilTopPart,
    });
    const frameSrcDirective = evilBoundary.split("; ").find((d) => d.startsWith("frame-src "))!;
    expect(frameSrcDirective).toContain(`http://evil.example.s.${nonce}.proxy.localhost:4567`);
    expect(frameSrcDirective).toContain(`http://*.evil.example.s.${nonce}.proxy.localhost:4567`);
    expect(frameSrcDirective).toContain(`http://*.s.${evilTopPart}.${nonce}.proxy.localhost:4567`);
    expect(frameSrcDirective).not.toContain(`http://*.s.${nonce}.proxy.localhost:4567`);
    expect(frameSrcDirective).not.toContain(`http://*.${nonce}.proxy.localhost:4567`);

    // 3. Two-pass <meta http-equiv="Content-Security-Policy"> updates inline script hashes after AST rewriting
    const inlineBody = "window.__metaHashCheck = window.top === window;";
    const origSha256 = crypto.createHash("sha256").update(inlineBody, "utf8").digest("base64");
    const jsCache = createJsRewriteCache();
    const metaHtml = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${origSha256}'"></head><body><script>${inlineBody}</script></body></html>`;
    const rewrittenMetaHtml = await rewriteHtml(metaHtml, {
      targetUrl: "https://app.example/",
      targetOrigin: "https://app.example",
      proxyPort: 4567,
      hostOrigin: "http://localhost:2233",
      preludeScriptUrl: "/__proxy_prelude.js",
      sessionNonce: nonce,
      preludeNonce: "pn-1",
      hashReplacements: new Map(),
      jsCache,
    });
    const rewrittenScriptMatch = rewrittenMetaHtml.match(/<body><script>([\s\S]*?)<\/script>/);
    expect(rewrittenScriptMatch).toBeTruthy();
    const expectedNewSha256 = crypto
      .createHash("sha256")
      .update(rewrittenScriptMatch![1]!, "utf8")
      .digest("base64");
    expect(expectedNewSha256).not.toBe(origSha256);
    expect(rewrittenMetaHtml).toContain(`'sha256-${expectedNewSha256}'`);

    const { url: upOrigin } = await createHttpFixtureServer((req, res) => {
      if (req.url === "/plain") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body>plain</body></html>");
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
    const hostOrigin = "http://localhost:2233";

    const scope1 = Scope.createRoot();
    try {
      scope1.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope1.provide(createDescriptor(SecretStorageService, { profileId: "sec-csp", key: new Uint8Array(32).fill(5) }));
      scope1.provide(createDescriptor(BrowserCookieService));
      scope1.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope1.provide(createDescriptor(BrowserProxyService));
      await scope1.ready();

      const proxy = scope1.get(BrowserProxyService);
      const sqlite = scope1.get(SqliteService);
      const proxyPort = proxy.port.value;
      const liveNonce = proxy.getSessionNonce();
      const upHostHeader = `${encodeOrigin(upOrigin)}.${liveNonce}.proxy.localhost:${proxyPort}`;

      // 4. Reject direct top-level browser tab visits (Sec-Fetch-Dest: document -> 403)
      const topDocRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/plain",
        headers: { "sec-fetch-dest": "document" },
      });
      expect(topDocRes.status).toBe(403);

      // 5. Disallow ServiceWorker scripts on http:// upstreams
      const swRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/sw.js",
        headers: { "service-worker": "script", "sec-fetch-dest": "serviceworker" },
      });
      expect(swRes.status).toBe(403);

      // 6. Plain http:// document gets boundary CSP (universal frame-ancestors + egress lock),
      // restrictive Permissions-Policy, and session-wide __proxy_cred sentinel cookie
      const plainRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: upHostHeader,
        path: "/plain",
        headers: { Referer: `${hostOrigin}/`, "sec-fetch-dest": "iframe" },
      });
      expect(plainRes.status).toBe(200);
      const cspHeader = String(plainRes.headers["content-security-policy"] ?? "");
      expect(cspHeader.split("; ")).toContain(
        `frame-ancestors ${hostOrigin} http://127.0.0.1:2233 http://*.${liveNonce}.proxy.localhost:${proxyPort}`,
      );
      expect(cspHeader).toContain(`connect-src 'self' data: blob: http://*.${liveNonce}.proxy.localhost:${proxyPort}`);
      expect(String(plainRes.headers["permissions-policy"] ?? "")).toContain("camera=()");
      expect(String(plainRes.headers["permissions-policy"] ?? "")).toContain("clipboard-read=()");
      const setCookieStr = Array.isArray(plainRes.headers["set-cookie"])
        ? plainRes.headers["set-cookie"].join("; ")
        : String(plainRes.headers["set-cookie"] ?? "");
      expect(setCookieStr).toContain("__proxy_cred=1");
      expect(setCookieStr).toContain(`Domain=.${liveNonce}.proxy.localhost`);

      // 7. Passive mixed content (https initiator -> http image on default port 80) autoupgrades via 307 to https
      const httpsInitOrigin = `http://${encodeOrigin("https://secure.example")}.${liveNonce}.proxy.localhost:${proxyPort}`;
      const passiveRes = await rawHttpRequest({
        port: proxyPort,
        hostHeader: `${encodeOrigin("http://localhost")}.${liveNonce}.proxy.localhost:${proxyPort}`,
        path: "/logo.png",
        headers: { Referer: `${httpsInitOrigin}/page`, "sec-fetch-dest": "image" },
      });
      expect(passiveRes.status).toBe(307);
      expect(String(passiveRes.headers["location"] ?? "")).toContain(
        `${encodeOrigin("https://localhost")}.${liveNonce}.proxy.localhost:${proxyPort}/logo.png`,
      );

      // 8. Seed a persisted HSTS row in SQLite and verify a fresh BrowserProxyService instance enforces it
      sqlite.write(
        "INSERT OR REPLACE INTO browser_hsts (host, expires_at, include_subdomains) VALUES (?, ?, ?)",
        "persisted-hsts.example",
        Date.now() + 3600_000,
        1,
      );
      await sqlite.flush();
    } finally {
      const sqlite = scope1.get(SqliteService);
      scope1.dispose();
      await sqlite.close();
    }

    const scope2 = Scope.createRoot();
    try {
      scope2.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope2.provide(createDescriptor(SecretStorageService, { profileId: "sec-csp", key: new Uint8Array(32).fill(5) }));
      scope2.provide(createDescriptor(BrowserCookieService));
      scope2.provide(createDescriptor(BrowserProxyConfigToken, { port: 0, hostOrigin }));
      scope2.provide(createDescriptor(BrowserProxyService));
      await scope2.ready();

      const proxy2 = scope2.get(BrowserProxyService);
      const port2 = proxy2.port.value;
      const nonce2 = proxy2.getSessionNonce();
      const hstsRes = await rawHttpRequest({
        port: port2,
        hostHeader: `${encodeOrigin("http://sub.persisted-hsts.example")}.${nonce2}.proxy.localhost:${port2}`,
        path: "/login",
        headers: { Referer: `${hostOrigin}/`, "sec-fetch-dest": "iframe" },
      });
      expect(hstsRes.status).toBe(307);
      expect(String(hstsRes.headers["location"] ?? "")).toBe(
        `http://${encodeOrigin("https://sub.persisted-hsts.example")}.${nonce2}.proxy.localhost:${port2}/login`,
      );
    } finally {
      const sqlite = scope2.get(SqliteService);
      scope2.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces boundary CSP egress blocking, sentinel uncredentialed CORS, and third-party storage/SameSite partitioning in real Chromium", async () => {
    const dir = createTempDir("in-app-browser-sec-partition-");
    const dbPath = join(dir, "store.db");

    // 1. Forbidden direct local server (must receive ZERO hits even when prelude is bypassed via window[0].fetch or srcdoc)
    let forbiddenHits = 0;
    const { port: forbiddenPort } = await createHttpFixtureServer((_req, res) => {
      forbiddenHits += 1;
      res.writeHead(200, { "access-control-allow-origin": "*" });
      res.end("FORBIDDEN_REACHED");
    });

    // 2. Site B / API server on 127.0.0.1:<portB> (distinct registrable site from "localhost")
    let embedCookiesSeen = "";
    let unpartitionedEscapeHits = 0;
    let corsNoCredCookie = "UNSET";
    let corsCredCookie = "UNSET";
    const { port: portB, url: siteBOrigin } = await createHttpFixtureServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (u.pathname === "/escape-probe") {
        unpartitionedEscapeHits += 1;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body>ESCAPED</body></html>");
        return;
      }
      if (u.pathname === "/embed") {
        embedCookiesSeen = req.headers.cookie || "";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body><script>
          window.__embedInfo = {
            host: window.location.hostname,
            storedBefore: localStorage.getItem("who"),
          };
          localStorage.setItem("who", "written-here");
          window.__embedInfo.storedAfter = localStorage.getItem("who");
          window.parent.postMessage({ type: "embed-ready", info: window.__embedInfo }, "*");
        </script></body></html>`);
        return;
      }
      if (u.pathname === "/public") {
        corsNoCredCookie = req.headers.cookie || "";
        res.writeHead(200, {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        });
        res.end(JSON.stringify({ cookie: req.headers.cookie || "" }));
        return;
      }
      if (u.pathname === "/private") {
        corsCredCookie = req.headers.cookie || "";
        const reqOrigin = req.headers.origin || "";
        res.writeHead(200, {
          "content-type": "application/json",
          "access-control-allow-origin": reqOrigin,
          "access-control-allow-credentials": "true",
        });
        res.end(JSON.stringify({ cookie: req.headers.cookie || "" }));
        return;
      }
      res.writeHead(404).end();
    });
    const sameSiteCrossOriginApi = `http://localhost:${portB}`;

    // 3. Site A server on localhost:<portA> (cross-site to 127.0.0.1:<portB>)
    const { port: portA } = await createHttpFixtureServer((req, res) => {
      if (req.url === "/redir-to-b") {
        res.writeHead(302, { location: `${siteBOrigin}/escape-probe` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <iframe id="child" src="${siteBOrigin}/embed"></iframe>
        <script>
          window.__childResult = null;
          window.__cspFrameViolations = [];
          document.addEventListener("securitypolicyviolation", (e) => {
            if (e.effectiveDirective === "frame-src") {
              window.__cspFrameViolations.push(e.blockedURI);
            }
          });
          window.addEventListener("message", (ev) => {
            if (ev.data && ev.data.type === "embed-ready") window.__childResult = ev.data.info;
          });
          window.__runChecks = async (unpartitionedEscapeUrl) => {
            // A. Bypass prelude completely via window[i].fetch (unpatched about:blank realm) to forbidden loopback port
            const blank = document.createElement("iframe");
            document.body.appendChild(blank);
            const rawBlankWin = window[window.length - 1];
            let blankBlocked = false;
            try {
              await rawBlankWin.fetch("http://127.0.0.1:${forbiddenPort}/leaked");
            } catch {
              blankBlocked = true;
            }
            // B. Bypass prelude via srcdoc iframe direct fetch AND srcdoc direct unpartitioned cross-site iframe
            const srcdocResult = await new Promise((resolve) => {
              const s = document.createElement("iframe");
              window.addEventListener("message", function onMsg(e) {
                if (e.data && e.data.type === "srcdoc-res") {
                  window.removeEventListener("message", onMsg);
                  resolve(e.data.blocked);
                }
              });
              s.srcdoc =
                '<iframe src="' + unpartitionedEscapeUrl + '"></iframe>' +
                '<script>fetch("http://127.0.0.1:${forbiddenPort}/srcdoc").then(()=>parent.postMessage({type:"srcdoc-res",blocked:false},"*"),()=>parent.postMessage({type:"srcdoc-res",blocked:true},"*"));</' + 'script>';
              document.body.appendChild(s);
            });
            // B2. Attempt same-site iframe 302 redirect escape to unpartitioned cross-site Site B
            const redirFrame = document.createElement("iframe");
            redirFrame.src = "/redir-to-b";
            document.body.appendChild(redirFrame);
            await new Promise((r) => setTimeout(r, 150));
            // C. Cross-origin uncredentialed CORS (ACAO:*) vs credentialed CORS (credentials: include)
            const noCred = await (await fetch("${sameSiteCrossOriginApi}/public")).json();
            const withCred = await (await fetch("${sameSiteCrossOriginApi}/private", { credentials: "include" })).json();
            // D. ServiceWorker registration must reject on http:// upstream
            let swBlocked = false;
            if (navigator.serviceWorker) {
              try {
                await navigator.serviceWorker.register("/sw.js");
              } catch {
                swBlocked = true;
              }
            } else {
              swBlocked = true;
            }
            return {
              blankBlocked,
              srcdocBlocked: srcdocResult,
              noCred,
              withCred,
              swBlocked,
              frameViolations: window.__cspFrameViolations.slice(),
            };
          };
        </script>
      </body></html>`);
    });
    const siteAOrigin = `http://localhost:${portA}`;

    const hostHtml = `<!doctype html><html><body>
      <iframe id="frame" referrerpolicy="origin" style="width:1200px;height:800px;border:0"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"></iframe>
      <script>
        const iframe = document.getElementById("frame");
        window.__open = (u) => new Promise((resolve) => {
          iframe.onload = () => resolve();
          iframe.src = u;
        });
      </script>
    </body></html>`;
    const { port: hostPort } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(hostHtml);
    });
    const hostOrigin = `http://host.proxy.localhost:${hostPort}`;

    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-part", key: new Uint8Array(32).fill(15) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const cookies = scope.get(BrowserCookieService);
      const proxyPort = proxy.port.value;
      const nonce = proxy.getSessionNonce();

      // Seed SameSite=Lax cookies on Site B (cross-site) and same-site cross-origin API (localhost:<portB>)
      cookies.setFromResponse(`${siteBOrigin}/`, [
        "lax_b=laxval; Path=/; HttpOnly; SameSite=Lax",
      ]);
      cookies.setFromResponse(`${sameSiteCrossOriginApi}/`, [
        "api_tok=cred123; Path=/; HttpOnly; SameSite=Lax",
      ]);

      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      await page.goto(`${hostOrigin}/`, { waitUntil: "domcontentloaded" });

      // Step 1: Load Site B first-party and seed its first-party localStorage
      const siteBFirstPartyUrl = `http://${encodeOrigin(siteBOrigin)}.${nonce}.proxy.localhost:${proxyPort}/embed`;
      await page.evaluate((u) => (window as unknown as { __open(u: string): Promise<void> }).__open(u), siteBFirstPartyUrl);
      const firstPartyFrame = page.frames().find((f) => f.url().includes(`/embed`));
      expect(firstPartyFrame).toBeTruthy();
      const firstPartyStorage = await firstPartyFrame!.evaluate(() => localStorage.getItem("who"));
      expect(firstPartyStorage).toBe("written-here");

      // Step 2: Load Site A (cross-site to Site B), which embeds Site B in a third-party iframe and runs CORS/CSP checks
      embedCookiesSeen = "";
      const siteAUrl = `http://${encodeOrigin(siteAOrigin)}.${nonce}.proxy.localhost:${proxyPort}/`;
      await page.evaluate((u) => (window as unknown as { __open(u: string): Promise<void> }).__open(u), siteAUrl);

      const siteAFrame = page.frames().find((f) => f.url().startsWith(`http://${encodeOrigin(siteAOrigin)}.`));
      expect(siteAFrame).toBeTruthy();
      await siteAFrame!.waitForFunction(() => Boolean((window as unknown as { __childResult?: unknown }).__childResult));

      const childInfo = await siteAFrame!.evaluate(
        () => (window as unknown as { __childResult: { host: string; storedBefore: string | null } }).__childResult,
      );
      // Partitioned third-party iframe MUST have a distinct storage partition (does NOT see first-party localStorage!)
      expect(childInfo.storedBefore).toBeNull();
      // Embedded third-party iframe URL in Chromium MUST carry the partition tag .t-<16hex>.
      const embeddedFrame = page.frames().find((f) => f.url().includes("/embed"));
      expect(embeddedFrame?.url()).toMatch(/\.t-[0-9a-f]{16}\./);
      // Partitioned third-party iframe MUST NOT receive SameSite=Lax cookies
      expect(embedCookiesSeen).not.toContain("lax_b=laxval");

      // Run direct egress bypass checks, partition escape checks (srcdoc + 302), sentinel CORS checks, and http SW block
      const unpartitionedEscapeUrl = `http://${encodeOrigin(siteBOrigin)}.${nonce}.proxy.localhost:${proxyPort}/escape-probe`;
      const runRes = await siteAFrame!.evaluate(
        (escapeUrl) =>
          (window as unknown as { __runChecks(u: string): Promise<{
            blankBlocked: boolean;
            srcdocBlocked: boolean;
            noCred: { cookie: string };
            withCred: { cookie: string };
            swBlocked: boolean;
            frameViolations: string[];
          }> }).__runChecks(escapeUrl),
        unpartitionedEscapeUrl,
      );
      expect(runRes.blankBlocked).toBe(true);
      expect(runRes.srcdocBlocked).toBe(true);
      expect(forbiddenHits).toBe(0);
      // Both srcdoc direct unpartitioned embed AND same-site 302 redirect escape MUST be blocked by CSP3 frame-src
      expect(unpartitionedEscapeHits).toBe(0);
      expect(runRes.frameViolations.length).toBeGreaterThanOrEqual(1);
      expect(runRes.noCred.cookie).toBe("");
      expect(corsNoCredCookie).toBe("");
      expect(runRes.withCred.cookie).toContain("api_tok=cred123");
      expect(corsCredCookie).toContain("api_tok=cred123");
      expect(runRes.swBlocked).toBe(true);

      await context.close();
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("forces cache-control no-store on proxied HTML so repeated visits mint fresh frameRegTokens", async () => {
    const dir = createTempDir("harness-browser-sec-nocache-");
    const dbPath = join(dir, "store.db");

    let upstreamHits = 0;
    const { url: upstreamOrigin } = await createHttpFixtureServer((_req, res) => {
      upstreamHits++;
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=600",
        etag: '"static-v1"',
      });
      res.end(`<!doctype html><html><head><title>CachedPage</title></head><body><h1>ok</h1></body></html>`);
    });

    const { url: hostOrigin } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html><body>
<iframe id="frame" style="width:800px;height:600px;border:0"></iframe>
<script>
  const iframe = document.getElementById("frame");
  window.__openAndRegister = (proxyUrl) => new Promise((resolve) => {
    const onMsg = (event) => {
      if (event.source === iframe.contentWindow && event.data && event.data.type === "__proxy_frame_register") {
        window.removeEventListener("message", onMsg);
        resolve({ regToken: String(event.data.regToken || ""), origin: event.origin });
      }
    };
    window.addEventListener("message", onMsg);
    iframe.src = proxyUrl;
  });
</script>
</body></html>`);
    });

    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-nocache", key: new Uint8Array(32).fill(16) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const proxyPort = proxy.port.value;
      const nonce = proxy.getSessionNonce();
      const targetProxyUrl = `http://${encodeOrigin(upstreamOrigin)}.${nonce}.proxy.localhost:${proxyPort}/cacheable`;

      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${hostOrigin}/`);

      const first = await page.evaluate(
        (u) => (window as unknown as { __openAndRegister(u: string): Promise<{ regToken: string; origin: string }> }).__openAndRegister(u),
        targetProxyUrl,
      );
      expect(first.regToken).toBeTruthy();
      expect(proxy.consumeFrameToken(first.regToken, first.origin)).toBe(true);

      const second = await page.evaluate(
        (u) => (window as unknown as { __openAndRegister(u: string): Promise<{ regToken: string; origin: string }> }).__openAndRegister(u),
        targetProxyUrl,
      );
      expect(second.regToken).toBeTruthy();
      expect(second.regToken).not.toBe(first.regToken);
      expect(proxy.consumeFrameToken(second.regToken, second.origin)).toBe(true);
      expect(upstreamHits).toBeGreaterThanOrEqual(2);

      await context.close();
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("emits __proxy_frame_unload on meta refresh redirect before new frame attaches", async () => {
    const dir = createTempDir("harness-browser-sec-unload-");
    const dbPath = join(dir, "store.db");

    const { url: destOrigin } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Final</title></head><body><h1>Ready</h1></body></html>`);
    });

    const { url: srcOrigin } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><meta http-equiv="refresh" content="0; url=${destOrigin}/final"></head><body>Redirecting</body></html>`);
    });

    const { url: hostOrigin } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html><body>
<iframe id="frame" style="width:800px;height:600px;border:0"></iframe>
<script>
  const iframe = document.getElementById("frame");
  const events = [];
  let activePort = null;
  window.addEventListener("message", (event) => {
    if (event.source !== iframe.contentWindow || !event.data) return;
    if (event.data.type === "__proxy_frame_register" && event.ports && event.ports[0]) {
      activePort = event.ports[0];
      events.push({ type: "register", url: event.data.url, regToken: event.data.regToken });
    } else if (event.data.type === "__proxy_frame_unload") {
      activePort = null;
      events.push({ type: "unload", regToken: event.data.regToken });
    } else if (event.data.type === "__proxy_ready") {
      events.push({ type: "ready", url: event.data.url, title: event.data.title });
    }
  });
  window.__start = (u) => { iframe.src = u; };
  window.__getEvents = () => events;
  window.__evalActive = (code) => new Promise((resolve, reject) => {
    if (!activePort) return reject(new Error("no activePort"));
    const requestId = "ev_" + Date.now();
    const timer = setTimeout(() => reject(new Error("timeout")), 3000);
    activePort.onmessage = (ev) => {
      if (ev.data && ev.data.requestId === requestId) {
        clearTimeout(timer);
        resolve(ev.data);
      }
    };
    activePort.start();
    activePort.postMessage({ type: "__proxy_eval", requestId, code });
  });
</script>
</body></html>`);
    });

    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-unload", key: new Uint8Array(32).fill(17) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const proxyPort = proxy.port.value;
      const nonce = proxy.getSessionNonce();
      const startUrl = `http://${encodeOrigin(srcOrigin)}.${nonce}.proxy.localhost:${proxyPort}/`;

      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${hostOrigin}/`);
      await page.evaluate((u) => (window as unknown as { __start(u: string): void }).__start(u), startUrl);
      await page.waitForFunction(() => {
        const evs = (window as unknown as { __getEvents(): Array<{ type: string; title?: string }> }).__getEvents();
        return evs.some((e) => e.type === "ready" && e.title === "Final");
      }, { timeout: 5000 });

      const events = await page.evaluate(() =>
        (window as unknown as { __getEvents(): Array<{ type: string; url?: string; regToken?: string; title?: string }> }).__getEvents(),
      );
      const registers = events.filter((e) => e.type === "register");
      const unloads = events.filter((e) => e.type === "unload");
      expect(registers.length).toBeGreaterThanOrEqual(2);
      expect(unloads.length).toBeGreaterThanOrEqual(1);
      expect(unloads[0]!.regToken).toBe(registers[0]!.regToken);

      const evalRes = await page.evaluate(() =>
        (window as unknown as { __evalActive(c: string): Promise<{ ok: boolean; value: unknown }> }).__evalActive("document.title"),
      );
      expect(evalRes.ok).toBe(true);
      expect(evalRes.value).toBe("Final");

      await context.close();
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("preserves effective unsafe-inline CSP and SameSite=Lax cookies across cross-site top-level SSO redirects", async () => {
    const baseOpts = {
      targetOrigin: "https://sso.example",
      proxyPort: 4567,
      hostOrigin: "http://localhost:2233",
      preludeNonce: "pn-unsafe",
    };
    expect(rewriteCsp("script-src 'self' 'unsafe-inline'", baseOpts)).toBe(
      "script-src 'self' 'unsafe-inline'",
    );
    expect(rewriteCsp("script-src 'unsafe-inline'", baseOpts)).toBe(
      "script-src 'unsafe-inline' 'self'",
    );
    expect(rewriteCsp("script-src 'self' 'unsafe-inline'; script-src-elem 'self'", baseOpts)).toBe(
      "script-src 'self' 'unsafe-inline'; script-src-elem 'self' 'nonce-pn-unsafe'",
    );
    expect(rewriteCsp("default-src 'unsafe-inline'", baseOpts)).toBe(
      "default-src 'unsafe-inline'; script-src 'unsafe-inline' 'self'",
    );
    expect(rewriteCsp("script-src 'self' 'unsafe-inline' 'sha256-abc'", baseOpts)).toContain(
      "'nonce-pn-unsafe'",
    );

    const dir = createTempDir("in-app-browser-sso-");
    const dbPath = join(dir, "store.db");
    let appOrigin = "";
    let idpOrigin = "";
    let callbackFetchDest = "";
    let callbackCookie = "";

    const [appFixture, idpFixture, hostFixture] = await Promise.all([
      createHttpFixtureServer((req, res) => {
        if (req.url === "/login") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><html><body><a id="sso" href="/auth/sso">SSO Login</a></body></html>`);
          return;
        }
        if (req.url === "/auth/sso") {
          res.writeHead(302, {
            "set-cookie": "mh_sso=state1; Path=/; HttpOnly; SameSite=Lax",
            location: `${idpOrigin}/oidc/auth`,
          });
          res.end();
          return;
        }
        if (req.url === "/callback") {
          callbackFetchDest = String(req.headers["sec-fetch-dest"] ?? "");
          callbackCookie = String(req.headers["cookie"] ?? "");
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end("<!doctype html><html><body>SSO_OK</body></html>");
          return;
        }
        res.writeHead(404).end();
      }),
      createHttpFixtureServer((req, res) => {
        if (req.url === "/oidc/auth") {
          res.writeHead(303, {
            "set-cookie": "_interaction=ix123; Path=/; HttpOnly; SameSite=Lax",
            location: "/direct/sso",
          });
          res.end();
          return;
        }
        if (req.url === "/direct/sso") {
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
              "default-src 'self'; script-src 'self' 'unsafe-inline'; script-src-attr 'unsafe-inline'",
          });
          res.end(`<!doctype html><html><head><script>
          window.__idpReady = "yes";
          window.addEventListener("DOMContentLoaded", () => {
            document.getElementById("go").addEventListener("click", async () => {
              const res = await fetch("/api/complete");
              const data = await res.json();
              if (data.ok) location.replace("${appOrigin}/callback");
            });
          });
        </script></head><body><button id="go" onclick="window.__attrClicked = true">Continue</button></body></html>`);
          return;
        }
        if (req.url === "/api/complete") {
          const hasCookie = String(req.headers["cookie"] ?? "").includes("_interaction=ix123");
          res.writeHead(hasCookie ? 200 : 400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: hasCookie }));
          return;
        }
        res.writeHead(404).end();
      }),
      createHttpFixtureServer((req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body>
        <iframe id="f" style="width:600px;height:400px" sandbox="allow-scripts allow-same-origin allow-forms allow-modals"></iframe>
        <script>window.__start = (u) => { document.getElementById("f").src = u; };</script>
      </body></html>`);
      }),
    ]);
    appOrigin = appFixture.url;
    idpOrigin = `http://localhost:${idpFixture.port}`;
    const hostOrigin = `http://localhost:${hostFixture.port}`;

    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-sso", key: new Uint8Array(32).fill(19) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const startUrl = `http://${encodeOrigin(appOrigin)}.${proxy.getSessionNonce()}.proxy.localhost:${proxy.port.value}/login`;

      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${hostOrigin}/`);
      await page.evaluate((u) => (window as unknown as { __start(u: string): void }).__start(u), startUrl);

      const frame = page.frameLocator("#f");
      await frame.locator("#sso").click();
      await frame.locator("#go").waitFor({ timeout: 10_000 });
      await frame.locator("#go").click();
      await frame.getByText("SSO_OK").waitFor({ timeout: 10_000 });

      expect(callbackCookie).toContain("mh_sso=state1");
      expect(callbackFetchDest).toBe("iframe");
      await context.close();
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("expands loopback host origins for X-Frame-Options and CSP without frame-ancestors", async () => {
    const xfoOnly = rewriteResponseHeaders(
      { "content-type": "text/html", "x-frame-options": "SAMEORIGIN" },
      {
        targetUrl: "https://sso.example.com/oidc/auth",
        proxyPort: 54321,
        hostOrigin: "http://localhost:2233",
        sessionNonce: "s-0123456789abcdef0123456789abcdef",
        isDocument: true,
      },
    );
    const xfoPolicies = Array.isArray(xfoOnly["content-security-policy"])
      ? xfoOnly["content-security-policy"]
      : [String(xfoOnly["content-security-policy"] ?? "")];
    expect(xfoPolicies[0]).toContain("frame-ancestors http://localhost:2233 http://127.0.0.1:2233 ");

    const cspNoFaWithXfo = rewriteResponseHeaders(
      {
        "content-type": "text/html",
        "content-security-policy": "default-src 'self'",
        "x-frame-options": "DENY",
      },
      {
        targetUrl: "https://app.example.com/",
        proxyPort: 54321,
        hostOrigin: "http://localhost:2233",
        sessionNonce: "s-0123456789abcdef0123456789abcdef",
        isDocument: true,
      },
    );
    const cspPolicies = Array.isArray(cspNoFaWithXfo["content-security-policy"])
      ? cspNoFaWithXfo["content-security-policy"]
      : [String(cspNoFaWithXfo["content-security-policy"] ?? "")];
    expect(cspPolicies[0]).toContain("frame-ancestors http://localhost:2233 http://127.0.0.1:2233");

    const [{ url: upstreamOrigin }, { port: hostPort }] = await Promise.all([
      createHttpFixtureServer((_req, res) => {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-frame-options": "SAMEORIGIN",
        });
        res.end("<!doctype html><html><body>XFO_LOOPBACK_OK</body></html>");
      }),
      createHttpFixtureServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body>
        <iframe id="f" style="width:400px;height:300px" sandbox="allow-scripts allow-same-origin"></iframe>
        <script>window.__load = (u) => { document.getElementById("f").src = u; };</script>
      </body></html>`);
      }),
    ]);
    const dir = createTempDir("sec-xfo-loopback-");
    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: join(dir, "store.db") }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-xfo-loopback", key: new Uint8Array(32).fill(21) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin: `http://localhost:${hostPort}`,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${hostPort}/`);
      await page.evaluate(
        (u) => (window as unknown as { __load(u: string): void }).__load(u),
        proxy.toProxyUrl(`${upstreamOrigin}/`),
      );
      await page.frameLocator("#f").getByText("XFO_LOOPBACK_OK").waitFor({ timeout: 10_000 });
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("updates CSP script-src hashes when rewriting inline importmap scripts", async () => {
    let upstreamOrigin = "";
    const [upstreamFixture, { port: hostPort }] = await Promise.all([
      createHttpFixtureServer((req, res) => {
        if (req.url === "/mod.js") {
          res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
          res.end("export const status = 'IMPORTMAP_CSP_OK';\n");
          return;
        }
        if (req.url === "/entry.js") {
          res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
          res.end("import { status } from 'demo'; document.body.textContent = status;\n");
          return;
        }
        if (req.url === "/bg.png" || req.url === "/border.png") {
          res.writeHead(200, { "content-type": "image/png" });
          res.end();
          return;
        }
        const origin = upstreamOrigin;
        const importMap = JSON.stringify({ imports: { demo: `${origin}/mod.js` } });
        const importMapHash = crypto.createHash("sha256").update(importMap, "utf8").digest("base64");
        const styleText = `body { background-image: url("${origin}/bg.png"); color: rgb(1, 2, 3); }`;
        const styleHash = crypto.createHash("sha256").update(styleText, "utf8").digest("base64");
        const inlineStyleAttr = `border-image-source: url("${origin}/border.png"); padding: 7px;`;
        const inlineStyleHash = crypto.createHash("sha256").update(inlineStyleAttr, "utf8").digest("base64");
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            `default-src 'none'; ` +
            `img-src 'self'; ` +
            `script-src 'self' 'sha256-${importMapHash}'; ` +
            `style-src 'self' 'sha256-${styleHash}'; ` +
            `style-src-attr 'unsafe-hashes' 'sha256-${inlineStyleHash}'`,
        });
        res.end(
          `<!doctype html><html><head>` +
            `<style>${styleText}</style>` +
            `<script type="importmap">${importMap}</script>` +
            `</head><body style='${inlineStyleAttr}'><script type="module" src="/entry.js"></script></body></html>`,
        );
      }),
      createHttpFixtureServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body>
        <iframe id="f" style="width:400px;height:300px" sandbox="allow-scripts allow-same-origin"></iframe>
        <script>window.__load = (u) => { document.getElementById("f").src = u; };</script>
      </body></html>`);
      }),
    ]);
    upstreamOrigin = upstreamFixture.url;
    const dir = createTempDir("sec-importmap-csp-hash-");
    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: join(dir, "store.db") }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "sec-importmap-csp-hash", key: new Uint8Array(32).fill(22) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin: `http://127.0.0.1:${hostPort}`,
          ssrf: { allowLocalHosts: true },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const page = await browser.newPage();
      const consoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      await page.goto(`http://127.0.0.1:${hostPort}/`);
      await page.evaluate(
        (u) => (window as unknown as { __load(u: string): void }).__load(u),
        proxy.toProxyUrl(`${upstreamOrigin}/`),
      );
      const frame = page.frameLocator("#f");
      await frame.getByText("IMPORTMAP_CSP_OK").waitFor({ timeout: 10_000 });
      const computed = await frame.locator("body").evaluate((el) => {
        const cs = getComputedStyle(el);
        return { color: cs.color, padding: cs.paddingLeft };
      });
      expect(computed).toEqual({ color: "rgb(1, 2, 3)", padding: "7px" });
      expect(consoleErrors.filter((e) => e.includes("Content Security Policy"))).toEqual([]);

      // Relative-only import maps should keep exact original formatting untouched
      const prettyRelative = `{\n  "imports": {\n    "rel": "/assets/rel.js"\n  }\n}`;
      const unchangedHtml = await rewriteHtml(
        `<script type="importmap">${prettyRelative}</script>`,
        {
          targetUrl: "https://example.com/",
          targetOrigin: "https://example.com",
          proxyPort: 54321,
          hostOrigin: "http://127.0.0.1:2233",
          preludeScriptUrl: "/__proxy_prelude.js",
          jsCache: createJsRewriteCache(),
        },
      );
      expect(unchangedHtml).toContain(`<script type="importmap">${prettyRelative}</script>`);
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
