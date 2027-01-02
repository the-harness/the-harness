import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { createJsRewriteCache } from "@harness/browser-ast";
import { BrowserCookieService } from "@harness/browser-cookie";
import { bundleEsm } from "@harness/bundler";
import { SqliteService } from "@harness/sqlite";
import { Impit } from "impit";
import { Agent, request as undiciRequest } from "undici";
import { WebSocketServer, WebSocket } from "ws";
import { onScopeDispose, readonly, ref, shallowRef } from "reactivity";
import type { Ref } from "reactivity";

import type { BrowserDownloadRecord, BrowserProxyConfig, SsrfPolicy } from "./contract.ts";
import {
  decodeProxyHost,
  decodeProxyHostInfo,
  fromProxyUrl,
  withIntegrityHint,
  withoutIntegrityHint,
  isAbsoluteOrProtocolRelative,
  toProxyOrigin,
  toProxyUrl,
} from "./origin-codec.ts";
import { createPinnedTunnel, type PinnedTunnel } from "./pinned-tunnel.ts";
import { checkSsrf } from "./ssrf-guard.ts";
import { createSniTlsOptions } from "./certs.ts";
import {
  computePartitionTag,
  rewriteCss,
  rewriteHtml,
  rewriteRequestHeaders,
  rewriteResponseHeaders,
  type SpoofedNavigatorProfile,
} from "./rewriters.ts";
import { browserHstsTable } from "./schema.ts";
import { buildWorkerPrelude } from "./client/worker-prelude.ts";

export {
  BrowserSession,
  BrowserSessionManager,
  type BrowserDialogEvent,
  type BrowserSessionManagerHooks,
  type BrowserSessionSetupContext,
  type CreateBrowserSessionOptions,
} from "@harness/browser";
export type { BrowserDownloadRecord, BrowserProxyConfig, SsrfPolicy } from "./contract.ts";
export {
  BrowserUiBridgeService,
  type RegisterBrowserSessionInput,
  type ReportCommandResultInput,
  type UpdateBrowserSessionStateInput,
} from "./ui-bridge.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_REQ_BODY_BYTES = 50 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024; // 32 MiB cap against zip-bomb OOM
const MAX_DOWNLOADS = 50;
const MAX_FRAME_TOKENS = 2000;
const FRAME_TOKEN_TTL_MS = 60_000;
const MAX_HSTS_HOSTS = 2000;
const MAX_HTTPS_FAILED_HOSTS = 1000;
const HTTPS_FAILED_TTL_MS = 10 * 60_000;
const HTTPS_PROBE_TIMEOUT_MS = 2500;

const ACTIVE_MIXED_DESTS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "worker",
  "sharedworker",
  "serviceworker",
  "audioworklet",
  "paintworklet",
  "object",
  "embed",
  "font",
  "manifest",
  "xslt",
  "empty",
]);

const PASSIVE_MIXED_DESTS = new Set(["image", "audio", "video"]);

function hasProxySentinelCookie(req: http.IncomingMessage): boolean {
  const raw = req.headers.cookie;
  if (!raw) return false;
  return /(?:^|;\s*)__proxy_cred=1(?:$|;)/.test(raw);
}

const gunzipAsync = promisify(zlib.gunzip);
const brotliDecompressAsync = promisify(zlib.brotliDecompress);
const inflateAsync = promisify(zlib.inflate);
const inflateRawAsync = promisify(zlib.inflateRaw);

function createPinnedLookup(ips: readonly string[]) {
  const ip = ips[0]!;
  const family = net.isIP(ip) === 6 ? 6 : 4;
  return (
    _hostname: string,
    options: unknown,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ) => {
    const opts = typeof options === "object" && options !== null ? (options as { all?: boolean }) : {};
    if (opts.all) {
      callback(
        null,
        ips.map((addr) => ({ address: addr, family: net.isIP(addr) === 6 ? 6 : 4 })),
      );
    } else {
      callback(null, ip, family);
    }
  };
}

function sanitizeDownloadFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, "/"));
  const clean = base
    .replace(/\0/g, "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\.\.+/g, ".")
    .replace(/^\.+/, "")
    .trim();
  return clean || "download";
}

export class BrowserProxyConfigToken {
  constructor(readonly value: BrowserProxyConfig = {}) {
  }
}

function parseSecChUaBrands(
  headerVal: string | undefined,
): Array<{ readonly brand: string; readonly version: string }> {
  if (!headerVal) return [];
  const brands: Array<{ readonly brand: string; readonly version: string }> = [];
  const re = /"([^"]+)"\s*;\s*v="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(headerVal)) !== null) {
    brands.push({ brand: m[1]!, version: m[2]! });
  }
  return brands;
}

async function probeImpitNavigatorProfile(
  impitClient: Impit,
): Promise<SpoofedNavigatorProfile | null> {
  let captured: Record<string, string | string[] | undefined> = {};
  const probeServer = http.createServer((req, res) => {
    captured = { ...req.headers };
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  await new Promise<void>((resolve) => probeServer.listen(0, "127.0.0.1", () => resolve()));
  const addr = probeServer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  try {
    const res = await impitClient.fetch(`http://127.0.0.1:${port}/__probe`);
    await res.text();
  } catch {
    return null;
  } finally {
    probeServer.close();
  }

  const userAgent = typeof captured["user-agent"] === "string" ? captured["user-agent"] : "";
  if (!userAgent) return null;
  const appVersion = userAgent.replace(/^Mozilla\//i, "");
  const chromeMatch = userAgent.match(/Chrome\/([\d.]+)/);
  const fullVersion = chromeMatch ? chromeMatch[1]! : "131.0.0.0";
  const majorVersion = fullVersion.split(".")[0]!;
  let brands = parseSecChUaBrands(
    typeof captured["sec-ch-ua"] === "string" ? captured["sec-ch-ua"] : undefined,
  );
  if (brands.length === 0) {
    brands = [
      { brand: "Chromium", version: majorVersion },
      { brand: "Google Chrome", version: majorVersion },
      { brand: "Not_A Brand", version: "24" },
    ];
  }
  const fullVersionList = brands.map((b) => ({
    brand: b.brand,
    version: b.brand.includes("Not") ? `${b.version}.0.0.0` : fullVersion,
  }));
  const mobile = String(captured["sec-ch-ua-mobile"] ?? "").trim() === "?1";
  const platform = String(captured["sec-ch-ua-platform"] ?? '"macOS"').replace(/^"|"$/g, "");

  return {
    userAgent,
    appVersion,
    brands,
    fullVersionList,
    uaFullVersion: fullVersion,
    mobile,
    platform,
  };
}

function buildErrorCorsHeaders(
  reqOriginHeader: string | undefined,
  proxyPort: number,
  hostOrigin: string,
  sessionNonce?: string,
): Record<string, string> {
  const h: Record<string, string> = { "content-type": "text/plain; charset=utf-8" };
  if (!reqOriginHeader) return h;
  let allowed = reqOriginHeader === hostOrigin;
  if (!allowed) {
    try {
      const parsed = new URL(reqOriginHeader);
      const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      allowed = port === proxyPort && decodeProxyHost(parsed.hostname, sessionNonce) !== null;
    } catch {}
  }
  if (allowed) {
    h["access-control-allow-origin"] = reqOriginHeader;
    h["access-control-allow-credentials"] = "true";
    h["vary"] = "Origin";
  }
  return h;
}

async function readStreamToBuffer(
  stream: AsyncIterable<Buffer | Uint8Array | string>,
  maxBytes = MAX_REQ_BODY_BYTES,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const err = new Error(`Request body exceeded limit of ${maxBytes} bytes`) as Error & {
        statusCode?: number;
      };
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readDecompressedBuffer(
  bodyStream: AsyncIterable<Buffer | Uint8Array | string>,
  contentEncoding: string,
): Promise<Buffer> {
  const rawBuf = await readStreamToBuffer(bodyStream, MAX_DECOMPRESSED_BYTES);
  if (rawBuf.length === 0) return rawBuf;
  const enc = contentEncoding.toLowerCase().trim();
  const zOpts = { maxOutputLength: MAX_DECOMPRESSED_BYTES };
  try {
    if (enc === "gzip" || enc === "x-gzip") {
      return await gunzipAsync(rawBuf, zOpts);
    }
    if (enc === "br") {
      return await brotliDecompressAsync(rawBuf, zOpts);
    }
    if (enc === "deflate") {
      try {
        return await inflateAsync(rawBuf, zOpts);
      } catch {
        return await inflateRawAsync(rawBuf, zOpts);
      }
    }
    if (enc === "zstd" && typeof zlib.zstdDecompress === "function") {
      const zstdAsync = promisify(zlib.zstdDecompress);
      return await zstdAsync(rawBuf, zOpts);
    }
  } catch {
    return rawBuf;
  }
  return rawBuf;
}

function extractHeadersFromFetchResponse(fetchHeaders: Headers): {
  readonly headersObj: Record<string, string | string[]>;
  readonly setCookies: string[];
} {
  const headersObj: Record<string, string | string[]> = {};
  for (const [k, v] of fetchHeaders.entries()) {
    const key = k.toLowerCase();
    if (key === "set-cookie") continue;
    const prev = headersObj[key];
    if (prev !== undefined) {
      headersObj[key] = Array.isArray(prev) ? [...prev, v] : [prev, v];
    } else {
      headersObj[key] = v;
    }
  }
  const setCookies =
    typeof fetchHeaders.getSetCookie === "function"
      ? fetchHeaders.getSetCookie()
      : fetchHeaders.has("set-cookie")
        ? [fetchHeaders.get("set-cookie")!]
        : [];
  if (setCookies.length > 0) headersObj["set-cookie"] = setCookies;
  return { headersObj, setCookies };
}

export class BrowserProxyService {
  private readonly cookieJar = inject(BrowserCookieService);
  private readonly configToken = optionalInject(BrowserProxyConfigToken);
  private readonly sqlite = optionalInject(SqliteService);
  private readonly jsCache = createJsRewriteCache({
    maxBytes: 64 * 1024 * 1024,
    helperFnThresholdBytes: 350_000,
  });
  private impitClient: Impit | null = null;
  private pinnedTunnel: PinnedTunnel | null = null;
  private readonly undiciDispatcher = new Agent({
    connect: { timeout: 15_000 },
    headersTimeout: 30_000,
    bodyTimeout: 0,
    keepAliveTimeout: 15_000,
    pipelining: 1,
  });

  private readonly _port = ref(0);
  private readonly _downloads = shallowRef<readonly BrowserDownloadRecord[]>([]);

  readonly port: Readonly<Ref<number>> = readonly(this._port);
  readonly downloads: Readonly<Ref<readonly BrowserDownloadRecord[]>> = readonly(this._downloads);

  private readonly sessionNonce = `s-${crypto.randomBytes(16).toString("hex")}`;
  private readonly frameRegTokens = new Map<string, { readonly proxyOrigin: string; readonly expiresAt: number }>();
  private readonly hstsHosts = new Map<string, { readonly expiresAt: number; readonly includeSubDomains: boolean }>();
  private readonly httpsFailedHosts = new Map<string, number>();
  private proxyScheme: "http:" | "https:" = "http:";
  private server: http.Server | https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private preludeCode = "";
  private spoofedNavigator: SpoofedNavigatorProfile | null = null;
  private hostOrigin = "";
  private readonly blockedPorts = new Set<number>();
  private ssrfPolicy: SsrfPolicy = {};
  private coiEnabled = false;

  private addBlockedOriginPort(origin: string): void {
    try {
      const parsed = new URL(origin);
      const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        this.blockedPorts.add(port);
      }
    } catch {}
  }

  private syncSsrfPolicy(): void {
    this.ssrfPolicy = {
      allowLocalHosts: this.ssrfPolicy.allowLocalHosts,
      blockedPorts: Array.from(this.blockedPorts),
    };
  }

  getSessionNonce(): string {
    return this.sessionNonce;
  }

  private mintFrameToken(proxyOrigin: string): string {
    const now = Date.now();
    if (this.frameRegTokens.size >= MAX_FRAME_TOKENS) {
      for (const [k, v] of this.frameRegTokens.entries()) {
        if (v.expiresAt <= now) this.frameRegTokens.delete(k);
      }
      while (this.frameRegTokens.size >= MAX_FRAME_TOKENS) {
        const oldest = this.frameRegTokens.keys().next().value;
        if (oldest === undefined) break;
        this.frameRegTokens.delete(oldest);
      }
    }
    const token = crypto.randomBytes(24).toString("base64url");
    this.frameRegTokens.set(token, {
      proxyOrigin: proxyOrigin.toLowerCase(),
      expiresAt: now + FRAME_TOKEN_TTL_MS,
    });
    return token;
  }

  consumeFrameToken(token: string, proxyOrigin: string): boolean {
    if (!token || !proxyOrigin) return false;
    const entry = this.frameRegTokens.get(token);
    if (!entry) return false;
    this.frameRegTokens.delete(token);
    if (entry.expiresAt <= Date.now()) return false;
    return entry.proxyOrigin === proxyOrigin.toLowerCase();
  }

  private recordHsts(targetUrl: string, rawHeader: string | string[] | undefined): void {
    if (!rawHeader) return;
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return;
    }
    if (parsed.protocol !== "https:") return;
    const host = parsed.hostname.toLowerCase();
    if (!host || net.isIP(host) !== 0) return;
    const headerStr = Array.isArray(rawHeader) ? rawHeader[0] ?? "" : rawHeader;
    const m = headerStr.match(/(?:^|;)\s*max-age\s*=\s*"?(\d+)"?/i);
    if (!m) return;
    const maxAge = Number(m[1]);
    if (!Number.isFinite(maxAge) || maxAge <= 0) {
      this.hstsHosts.delete(host);
      this.sqlite?.write("DELETE FROM browser_hsts WHERE host = ?", host);
      return;
    }
    const includeSubDomains = /(?:^|;)\s*includesubdomains\b/i.test(headerStr);
    if (this.hstsHosts.size >= MAX_HSTS_HOSTS && !this.hstsHosts.has(host)) {
      const oldest = this.hstsHosts.keys().next().value;
      if (oldest !== undefined) {
        this.hstsHosts.delete(oldest);
        this.sqlite?.write("DELETE FROM browser_hsts WHERE host = ?", oldest);
      }
    }
    const expiresAt = Date.now() + Math.min(maxAge, 365 * 24 * 3600) * 1000;
    this.hstsHosts.set(host, {
      expiresAt,
      includeSubDomains,
    });
    this.sqlite?.write(
      "INSERT OR REPLACE INTO browser_hsts (host, expires_at, include_subdomains) VALUES (?, ?, ?)",
      host,
      expiresAt,
      includeSubDomains ? 1 : 0,
    );
  }

  private shouldUpgradeHsts(parsed: URL): boolean {
    if (parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || net.isIP(host) !== 0) return false;
    const now = Date.now();
    const exact = this.hstsHosts.get(host);
    if (exact) {
      if (exact.expiresAt > now) return true;
      this.hstsHosts.delete(host);
      this.sqlite?.write("DELETE FROM browser_hsts WHERE host = ?", host);
    }
    let dot = host.indexOf(".");
    while (dot > 0) {
      const parent = host.slice(dot + 1);
      const entry = this.hstsHosts.get(parent);
      if (entry) {
        if (entry.expiresAt > now) {
          if (entry.includeSubDomains) return true;
        } else {
          this.hstsHosts.delete(parent);
          this.sqlite?.write("DELETE FROM browser_hsts WHERE host = ?", parent);
        }
      }
      dot = host.indexOf(".", dot + 1);
    }
    return false;
  }

  private canAttemptHttpsFirst(
    parsed: URL,
    secFetchDest: string,
    partitionTag: string | null,
    method: string,
  ): boolean {
    if (secFetchDest !== "iframe" || partitionTag) return false;
    if (method !== "GET" && method !== "HEAD") return false;
    if (parsed.protocol !== "http:") return false;
    if (parsed.port && parsed.port !== "80") return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost") || net.isIP(host) !== 0) {
      return false;
    }
    const failedAt = this.httpsFailedHosts.get(host);
    if (failedAt !== undefined) {
      if (Date.now() - failedAt < HTTPS_FAILED_TTL_MS) return false;
      this.httpsFailedHosts.delete(host);
    }
    return true;
  }

  private markHttpsFailed(host: string): void {
    if (this.httpsFailedHosts.size >= MAX_HTTPS_FAILED_HOSTS) {
      const oldest = this.httpsFailedHosts.keys().next().value;
      if (oldest !== undefined) this.httpsFailedHosts.delete(oldest);
    }
    this.httpsFailedHosts.set(host.toLowerCase(), Date.now());
  }

  private async probeHttpsUpgrade(upgradedUrl: string, host: string): Promise<boolean> {
    const ssrfHttps = await checkSsrf(upgradedUrl, this.ssrfPolicy);
    if (!ssrfHttps.ok) {
      this.markHttpsFailed(host);
      return false;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        this.fetchUpstream(upgradedUrl, "HEAD", {}, null, ssrfHttps.ips),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("HTTPS probe timed out")), HTTPS_PROBE_TIMEOUT_MS);
        }),
      ]);
      if (res.via === "impit") {
        void res.fetchRes.body?.cancel?.().catch(() => {});
      } else {
        await res.undiciRes.body.dump().finally(() => res.pinnedAgent.close());
      }
      if (res.statusCode >= 500) {
        this.markHttpsFailed(host);
        return false;
      }
      if (res.statusCode >= 300 && res.statusCode < 400) {
        const loc = Array.isArray(res.headers["location"])
          ? res.headers["location"][0]
          : res.headers["location"];
        if (loc) {
          try {
            const locUrl = new URL(loc, upgradedUrl);
            if (locUrl.protocol === "http:" && locUrl.hostname.toLowerCase() === host.toLowerCase()) {
              this.markHttpsFailed(host);
              return false;
            }
          } catch {}
        }
      }
      return true;
    } catch {
      this.markHttpsFailed(host);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private sendUpgradeRedirect(
    res: http.ServerResponse,
    upgradedUrl: string,
    partitionTag: string | null,
  ): void {
    res.writeHead(307, {
      location: toProxyUrl(
        upgradedUrl,
        null,
        this._port.value,
        this.proxyScheme,
        this.sessionNonce,
        partitionTag,
      ),
      "cache-control": "no-store",
    });
    res.end();
  }

  registerHostOrigin(origin: string): void {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`Invalid host origin: ${origin}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported host origin protocol: ${parsed.protocol}`);
    }
    const host = parsed.hostname.toLowerCase();
    const isLoopback =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".localhost");
    if (!isLoopback) {
      throw new Error(`Refusing non-loopback host origin: ${parsed.origin}`);
    }
    this.hostOrigin = parsed.origin;
    this.addBlockedOriginPort(parsed.origin);
    this.syncSsrfPolicy();
  }

  constructor() {
    onServiceInit(async () => {
      await this.initialize();
    });

    onScopeDispose(() => {
      void this.dispose();
    });
  }

  private async initialize(): Promise<void> {
    const cfg = this.configToken?.value ?? {};
    const useHttps = Boolean(cfg.https);
    this.coiEnabled = Boolean(cfg.coi);
    this.proxyScheme = useHttps ? "https:" : "http:";
    this.hostOrigin = cfg.hostOrigin ?? `${this.proxyScheme}//host.proxy.localhost:3456`;

    if (this.sqlite) {
      await this.sqlite.ensureTable(browserHstsTable);
      const rows = await this.sqlite.read<{
        readonly host: string;
        readonly expires_at: number;
        readonly include_subdomains: number;
      }>("SELECT host, expires_at, include_subdomains FROM browser_hsts");
      const now = Date.now();
      for (const row of rows) {
        if (row.expires_at <= now) {
          this.sqlite.write("DELETE FROM browser_hsts WHERE host = ?", row.host);
          continue;
        }
        this.hstsHosts.set(row.host, {
          expiresAt: row.expires_at,
          includeSubDomains: row.include_subdomains !== 0,
        });
      }
    }

    const prebuiltPrelude = path.resolve(__dirname, "./client/prelude.js");
    let rawPrelude: string;
    if (existsSync(prebuiltPrelude)) {
      rawPrelude = await readFile(prebuiltPrelude, "utf8");
    } else {
      // Bundle client prelude in-memory via @harness/bundler (zero dist/ on disk)
      const preludeEntry = path.resolve(__dirname, "./client/prelude.ts");
      const bundled = await bundleEsm({ entry: preludeEntry, platform: "browser" });
      const entryAsset = bundled.assets[bundled.entry];
      if (!entryAsset) {
        throw new Error(`Failed to bundle browser-proxy prelude from ${preludeEntry}`);
      }
      rawPrelude = new TextDecoder().decode(entryAsset.code);
    }
    this.preludeCode = rawPrelude.replace(/\n?export\s*\{\s*\}\s*;?\s*$/, "");

    this.spoofedNavigator = await probeImpitNavigatorProfile(
      new Impit({ browser: "chrome", followRedirects: false }),
    );
    this.pinnedTunnel = await createPinnedTunnel(() => this.ssrfPolicy);
    this.impitClient = new Impit({
      browser: "chrome",
      followRedirects: false,
      proxyUrl: this.pinnedTunnel.proxyUrl,
    });

    const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
      void this.handleProxyHttp(req, res);
    };

    if (useHttps) {
      const certsDir = cfg.certsDir ?? path.join(os.tmpdir(), "harness-browser-proxy-certs");
      const tlsOpts = createSniTlsOptions(certsDir);
      this.server = https.createServer({ ...tlsOpts, maxHeaderSize: 131_072 }, handler);
    } else {
      this.server = http.createServer({ maxHeaderSize: 131_072 }, handler);
    }

    this.wss = new WebSocketServer({ noServer: true });
    this.server.on("upgrade", (req, socket, head) => {
      void this.handleWsUpgrade(req, socket, head);
    });

    const requestedPort = cfg.port ?? 0;
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(requestedPort, "127.0.0.1", () => {
        this.server!.off("error", reject);
        resolve();
      });
    });

    const addr = this.server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
    this._port.value = actualPort;

    for (const p of cfg.ssrf?.blockedPorts ?? []) {
      this.blockedPorts.add(p);
    }
    this.blockedPorts.add(actualPort);
    this.blockedPorts.add(this.pinnedTunnel.port);
    this.addBlockedOriginPort(this.hostOrigin);
    this.ssrfPolicy = {
      allowLocalHosts: cfg.ssrf?.allowLocalHosts,
      blockedPorts: Array.from(this.blockedPorts),
    };
  }

  private async dispose(): Promise<void> {
    const srv = this.server;
    const wss = this.wss;
    const tunnel = this.pinnedTunnel;
    this.server = null;
    this.wss = null;
    this.pinnedTunnel = null;
    this.impitClient = null;
    this.frameRegTokens.clear();
    if (wss) {
      try {
        wss.close();
      } catch {}
    }
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    if (tunnel) {
      await tunnel.close().catch(() => {});
    }
    try {
      await this.undiciDispatcher.close();
    } catch {}
  }

  toProxyUrl(targetUrl: string): string {
    let effective = targetUrl;
    try {
      const parsed = new URL(targetUrl);
      if (this.shouldUpgradeHsts(parsed)) {
        const portPart = parsed.port && parsed.port !== "80" ? `:${parsed.port}` : "";
        effective = `https://${parsed.hostname}${portPart}${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
    } catch {}
    return toProxyUrl(effective, null, this._port.value, this.proxyScheme, this.sessionNonce);
  }

  fromProxyUrl(proxyUrl: string): string {
    return fromProxyUrl(proxyUrl);
  }

  clearDownloads(): void {
    this._downloads.value = [];
  }

  private recordDownload(entry: {
    readonly url: string;
    readonly contentDisposition: string;
    readonly contentType: string;
    readonly contentLength: string | string[] | undefined;
  }): void {
    let filename = "";
    const mStar = entry.contentDisposition.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
    const mPlain = entry.contentDisposition.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
    if (mStar) {
      try {
        filename = decodeURIComponent(mStar[1]!);
      } catch {
        filename = mStar[1]!;
      }
    } else if (mPlain) {
      filename = mPlain[1]!.trim();
    }
    if (!filename) {
      try {
        filename = path.basename(new URL(entry.url).pathname) || "download";
      } catch {
        filename = "download";
      }
    }
    const next: BrowserDownloadRecord = {
      id: crypto.randomBytes(6).toString("hex"),
      url: entry.url,
      filename: sanitizeDownloadFilename(filename),
      contentType: entry.contentType || "application/octet-stream",
      contentLength: entry.contentLength ? Number(entry.contentLength) : null,
      timestamp: Date.now(),
    };
    this._downloads.value = [next, ...this._downloads.value].slice(0, MAX_DOWNLOADS);
  }

  private async handleCookieWrite(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const reqOrigin = req.headers["origin"];
    if (!reqOrigin) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Missing Origin header" }));
      return;
    }

    let source: ReturnType<typeof decodeProxyHostInfo> = null;
    try {
      const parsed = new URL(reqOrigin);
      const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      if (port === this._port.value && parsed.host === req.headers.host) {
        source = decodeProxyHostInfo(parsed.hostname, this.sessionNonce);
      }
    } catch {}

    if (!source) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Forbidden origin for cookie-write" }));
      return;
    }

    const corsHeaders: Record<string, string> = {
      "access-control-allow-origin": reqOrigin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      vary: "Origin",
    };

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, corsHeaders);
      res.end();
      return;
    }

    try {
      const raw = (await readStreamToBuffer(req, 65_536)).toString("utf8");
      const parsed = JSON.parse(raw || "{}") as { cookie?: unknown };
      if (typeof parsed.cookie !== "string" || !parsed.cookie.trim()) {
        res.writeHead(400, { ...corsHeaders, "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Invalid cookie string" }));
        return;
      }
      const ok = this.cookieJar.setFromClient(source.origin + "/", parsed.cookie, {
        partitionTag: source.partitionTag ?? computePartitionTag(source.origin),
        siteOrigin: source.partitionTag ? "https://cross-site.invalid" : source.origin,
      });
      if (!ok) {
        res.writeHead(403, { ...corsHeaders, "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Rejected cookie mutation" }));
        return;
      }
      res.writeHead(200, { ...corsHeaders, "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(400, { ...corsHeaders, "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: msg }));
    }
  }

  private async fetchUpstream(
    targetUrl: string,
    method: string,
    upstreamHeaders: Record<string, string | string[]>,
    reqBodyBuf: Buffer | null,
    pinnedIps: readonly string[],
  ) {
    const isIdempotent = method === "GET" || method === "HEAD";
    try {
      const impitHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(upstreamHeaders)) {
        if (k === "host" || k === "content-length" || k === "user-agent" || k.startsWith("sec-ch-ua")) {
          continue;
        }
        impitHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
      }

      const impitClient = this.impitClient;
      if (!impitClient) throw new Error("Proxy HTTP client not initialized");

      const fetchRes = await impitClient.fetch(targetUrl, {
        method: method as "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS",
        headers: impitHeaders,
        body: reqBodyBuf && reqBodyBuf.length > 0 ? reqBodyBuf : undefined,
      });

      const { headersObj, setCookies } = extractHeadersFromFetchResponse(fetchRes.headers);
      return {
        via: "impit" as const,
        statusCode: fetchRes.status,
        headers: headersObj,
        setCookies,
        autoDecompressed: Boolean(headersObj["content-encoding"]),
        fetchRes,
      };
    } catch (impitErr) {
      // Never blindly retry non-idempotent methods (POST/PUT/DELETE) on fallback
      if (!isIdempotent) throw impitErr;

      // Pin resolved DNS IPs on undici fallback to prevent DNS-rebinding TOCTOU
      const pinnedAgent = new Agent({
        connect: {
          timeout: 15_000,
          lookup: createPinnedLookup(pinnedIps) as never,
        },
        headersTimeout: 30_000,
        bodyTimeout: 0,
      });
      try {
        const uRes = await undiciRequest(targetUrl, {
          method,
          headers: upstreamHeaders,
          body: reqBodyBuf && reqBodyBuf.length > 0 ? reqBodyBuf : undefined,
          dispatcher: pinnedAgent,
        });
        const rawSC = uRes.headers["set-cookie"];
        const setCookies = !rawSC ? [] : Array.isArray(rawSC) ? rawSC : [rawSC];
        return {
          via: "undici" as const,
          statusCode: uRes.statusCode,
          headers: uRes.headers as Record<string, string | string[] | undefined>,
          setCookies,
          autoDecompressed: false,
          undiciRes: uRes,
          pinnedAgent,
        };
      } catch (fallbackErr) {
        await pinnedAgent.close().catch(() => {});
        throw fallbackErr;
      }
    }
  }

  private async handleProxyHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const reqPath = (req.url || "/").split("?")[0]!;
      const host = req.headers.host || "";
      const decodedHost = decodeProxyHostInfo(host, this.sessionNonce);
      if (!decodedHost) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden: invalid or missing proxy session nonce");
        return;
      }
      const { origin: targetOrigin, partitionTag } = decodedHost;

      if (reqPath === "/__proxy_prelude.js") {
        res.writeHead(200, {
          "content-type": "application/javascript; charset=utf-8",
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
          "cache-control": "no-cache",
        });
        res.end(this.preludeCode);
        return;
      }

      if (reqPath === "/__proxy_worker_prelude.js") {
        const parsedReqUrl = new URL(req.url || "/", "http://localhost");
        const workerTargetUrl = parsedReqUrl.searchParams.get("url") || `${targetOrigin}/`;
        res.writeHead(200, {
          "content-type": "application/javascript; charset=utf-8",
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
          "cache-control": "no-cache",
        });
        res.end(
          buildWorkerPrelude({
            targetOrigin,
            targetUrl: workerTargetUrl,
            proxyPort: this._port.value,
            hostOrigin: this.hostOrigin,
            proxyScheme: this.proxyScheme,
            sessionNonce: this.sessionNonce,
            partitionTag: partitionTag ?? undefined,
          }),
        );
        return;
      }

      if (reqPath === "/__proxy_api/cookie-write") {
        await this.handleCookieWrite(req, res);
        return;
      }

      const secFetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
      // Reject direct top-level browser tab visits so proxy URLs only load inside the Harness iframe
      if (secFetchDest === "document") {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden: proxied pages must be loaded inside the Harness iframe");
        return;
      }

      const rawPath = req.url || "/";
      const upstreamPath = secFetchDest === "script" || secFetchDest === "style"
        ? withoutIntegrityHint(rawPath)
        : rawPath;
      const preserveBytes = rawPath !== upstreamPath;
      const targetUrl = targetOrigin + upstreamPath;
      const reqOriginHeader = req.headers["origin"];

      // Disallow ServiceWorker script registration on non-HTTPS upstreams (mirrors Secure Context policy)
      if (
        targetOrigin.startsWith("http:") &&
        String(req.headers["service-worker"] || "").toLowerCase() === "script"
      ) {
        res.writeHead(
          403,
          buildErrorCorsHeaders(reqOriginHeader, this._port.value, this.hostOrigin, this.sessionNonce),
        );
        res.end("Service workers are disallowed on non-HTTPS origins");
        return;
      }

      // Enforce remembered HSTS upgrades and HTTPS-First probes before making plaintext HTTP requests upstream
      try {
        const parsedTarget = new URL(targetUrl);
        if (this.shouldUpgradeHsts(parsedTarget)) {
          const portPart = parsedTarget.port && parsedTarget.port !== "80" ? `:${parsedTarget.port}` : "";
          const upgradedUrl = `https://${parsedTarget.hostname}${portPart}${parsedTarget.pathname}${parsedTarget.search}`;
          this.sendUpgradeRedirect(res, preserveBytes ? withIntegrityHint(upgradedUrl) : upgradedUrl, partitionTag);
          return;
        }
        if (
          this.canAttemptHttpsFirst(parsedTarget, secFetchDest, partitionTag, req.method || "GET")
        ) {
          const upgradedUrl = `https://${parsedTarget.hostname}${parsedTarget.pathname}${parsedTarget.search}`;
          if (await this.probeHttpsUpgrade(upgradedUrl, parsedTarget.hostname)) {
            this.sendUpgradeRedirect(res, upgradedUrl, partitionTag);
            return;
          }
        }
      } catch {}

      const ssrf = await checkSsrf(targetUrl, this.ssrfPolicy);
      if (!ssrf.ok) {
        res.writeHead(
          403,
          buildErrorCorsHeaders(reqOriginHeader, this._port.value, this.hostOrigin, this.sessionNonce),
        );
        res.end(`SSRF blocked: ${ssrf.reason}`);
        return;
      }

      const {
        headers: upstreamHeaders,
        fetchSite,
        initiatorOrigin,
        isHostInitiatedNav,
        cookiePartitionTag,
      } = rewriteRequestHeaders(req.headers, {
        targetOrigin,
        hostOrigin: this.hostOrigin,
        sessionNonce: this.sessionNonce,
        partitionTag,
      });

      // Enforce server-side Mixed Content policy even when local proxy runs on HTTP:
      // block active mixed content and autoupgrade passive mixed content (image/audio/video) to HTTPS.
      // Top-level tab navigations (no partitionTag) from HTTPS -> HTTP (e.g. links or <meta refresh>) are allowed.
      const isTopLevelTabNav = secFetchDest === "iframe" && !partitionTag;
      if (initiatorOrigin && initiatorOrigin.startsWith("https:") && targetOrigin.startsWith("http:")) {
        if (ACTIVE_MIXED_DESTS.has(secFetchDest) && !isTopLevelTabNav) {
          res.writeHead(
            403,
            buildErrorCorsHeaders(reqOriginHeader, this._port.value, this.hostOrigin, this.sessionNonce),
          );
          res.end("Mixed content blocked");
          return;
        }
        if (PASSIVE_MIXED_DESTS.has(secFetchDest)) {
          try {
            const parsedPassive = new URL(targetUrl);
            if (!parsedPassive.port || parsedPassive.port === "80") {
              const upgradedUrl = `https://${parsedPassive.hostname}${parsedPassive.pathname}${parsedPassive.search}`;
              res.writeHead(307, {
                location: toProxyUrl(
                  upgradedUrl,
                  null,
                  this._port.value,
                  this.proxyScheme,
                  this.sessionNonce,
                  partitionTag,
                ),
                "cache-control": "no-store",
              });
              res.end();
              return;
            }
          } catch {}
        }
      }

      const secFetchMode = String(req.headers["sec-fetch-mode"] || "").toLowerCase();
      const sentinelPresent = hasProxySentinelCookie(req);
      // Omit upstream cookies on uncredentialed CORS requests (where Chromium omits __proxy_cred)
      const allowCookiesForRequest = secFetchMode !== "cors" || sentinelPresent;
      const isTopLevelNav = isTopLevelTabNav || (!partitionTag && isHostInitiatedNav);
      const isCrossSiteContext = fetchSite === "cross-site" || Boolean(partitionTag) ||
        (cookiePartitionTag !== undefined && cookiePartitionTag !== computePartitionTag(targetOrigin));
      const cookieContext = {
        partitionTag: cookiePartitionTag,
        isTopLevelNavigation: isTopLevelNav,
        siteOrigin: isCrossSiteContext ? "https://cross-site.invalid" : targetOrigin,
        method: req.method || "GET",
      };
      if (allowCookiesForRequest) {
        const jarCookie = this.cookieJar.getCookieHeader(targetUrl, cookieContext);
        if (jarCookie) upstreamHeaders["cookie"] = jarCookie;
      }

      let reqBodyBuf: Buffer | null = null;
      if (req.method && req.method !== "GET" && req.method !== "HEAD") {
        try {
          reqBodyBuf = await readStreamToBuffer(req);
        } catch (err) {
          const e = err as Error & { statusCode?: number };
          res.writeHead(
            e.statusCode || 413,
            buildErrorCorsHeaders(reqOriginHeader, this._port.value, this.hostOrigin, this.sessionNonce),
          );
          res.end(e.message);
          return;
        }
      }

      let upstream;
      try {
        upstream = await this.fetchUpstream(
          targetUrl,
          req.method || "GET",
          upstreamHeaders,
          reqBodyBuf,
          ssrf.ips,
        );
      } catch (err) {
        if (!res.headersSent) {
          const msg = err instanceof Error ? err.message : String(err);
          res.writeHead(
            502,
            buildErrorCorsHeaders(reqOriginHeader, this._port.value, this.hostOrigin, this.sessionNonce),
          );
          res.end(`Proxy upstream error for ${targetUrl}: ${msg}`);
        }
        return;
      }

      const statusCode = upstream.statusCode;
      const rawLocation = upstream.headers["location"];
      const locationStr = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;

      if (statusCode >= 300 && statusCode < 400 && typeof locationStr === "string") {
        let resolvedLoc: string | null = null;
        try {
          resolvedLoc = new URL(locationStr, targetUrl).href;
        } catch {}
        if (resolvedLoc) {
          const redirSsrf = await checkSsrf(resolvedLoc, this.ssrfPolicy);
          if (!redirSsrf.ok) {
            try {
              if (upstream.via === "impit") await upstream.fetchRes.body?.cancel();
              else await upstream.undiciRes.body.dump();
            } catch {}
            if (upstream.via === "undici") {
              await upstream.pinnedAgent.close().catch(() => {});
            }
            res.writeHead(
              403,
              buildErrorCorsHeaders(reqOriginHeader, this._port.value, this.hostOrigin, this.sessionNonce),
            );
            res.end(`SSRF redirect blocked: ${redirSsrf.reason}`);
            return;
          }
        }
      }

      this.recordHsts(targetUrl, upstream.headers["strict-transport-security"]);
      const rawCsd = upstream.headers["clear-site-data"];
      if (allowCookiesForRequest && rawCsd && targetOrigin.startsWith("https:")) {
        const csdVal = Array.isArray(rawCsd) ? rawCsd.join(", ") : String(rawCsd);
        if (/"cookies"|"\*"/i.test(csdVal)) {
          try {
            this.cookieJar.clear(new URL(targetUrl).hostname, cookieContext);
          } catch {}
        }
      }

      const nonHttpOnlyRecords = allowCookiesForRequest
        ? this.cookieJar.setFromResponse(targetUrl, upstream.setCookies, cookieContext)
        : [];
      const isSameOriginRequest = fetchSite === "same-origin" || fetchSite === "none";

      const contentType = String(upstream.headers["content-type"] || "").toLowerCase();
      const contentEncoding = String(upstream.headers["content-encoding"] || "");
      const contentDisposition = String(upstream.headers["content-disposition"] || "");
      const isAttachment = contentDisposition.toLowerCase().includes("attachment");
      if (isAttachment) {
        this.recordDownload({
          url: targetUrl,
          contentDisposition,
          contentType,
          contentLength: upstream.headers["content-length"],
        });
      }

      const isNoBodyStatus =
        req.method === "HEAD" ||
        statusCode === 204 ||
        statusCode === 304 ||
        (statusCode >= 300 && statusCode < 400);

      const isHtml =
        !isAttachment &&
        !isNoBodyStatus &&
        secFetchDest !== "empty" &&
        (contentType.includes("text/html") || contentType.includes("application/xhtml+xml"));
      const isSvgOrXml =
        contentType.includes("image/svg+xml") ||
        contentType.includes("application/xml") ||
        contentType.includes("text/xml");
      const isCss = !preserveBytes && !isAttachment && !isNoBodyStatus && secFetchDest !== "empty" && contentType.includes("text/css");
      const isWorkletRequest = secFetchDest === "audioworklet" || secFetchDest === "paintworklet";
      const isWorkerRequest = secFetchDest === "worker" || secFetchDest === "sharedworker";
      const isJs =
        !preserveBytes &&
        !isAttachment &&
        !isNoBodyStatus &&
        secFetchDest !== "empty" &&
        (contentType.includes("javascript") ||
          contentType.includes("ecmascript") ||
          isWorkletRequest);
      const isEmbeddedDocument =
        isHtml ||
        isSvgOrXml ||
        isWorkerRequest ||
        secFetchDest === "iframe" ||
        secFetchDest === "document" ||
        secFetchDest === "object" ||
        secFetchDest === "embed";

      const proxyPort = this._port.value;
      const proxyScheme = this.proxyScheme;
      const sessionNonce = this.sessionNonce;
      const topSitePartitionTag = partitionTag ? null : computePartitionTag(targetOrigin);
      const plantSentinelCookie = isEmbeddedDocument && !isWorkerRequest && !sentinelPresent;

      if (isHtml || isCss || isJs) {
        try {
          const rawBuf =
            upstream.via === "impit"
              ? upstream.fetchRes.body
                ? await readStreamToBuffer(upstream.fetchRes.body, MAX_DECOMPRESSED_BYTES)
                : Buffer.alloc(0)
              : await readDecompressedBuffer(upstream.undiciRes.body, contentEncoding);

          const text = rawBuf.toString("utf8");

          const specRewriter = (specifier: string) =>
            isAbsoluteOrProtocolRelative(specifier)
              ? toProxyUrl(specifier, targetUrl, proxyPort, proxyScheme, sessionNonce, partitionTag)
              : specifier;

          let rewritten: string;
          let preludeNonce: string | undefined;
          let hashReplacements: Map<string, string> | undefined;
          if (isHtml) {
            preludeNonce = crypto.randomBytes(16).toString("base64");
            hashReplacements = new Map<string, string>();
            const initialCookies = this.cookieJar.getClientCookies(targetUrl, {
              partitionTag: partitionTag && partitionTag !== cookiePartitionTag
                ? undefined
                : partitionTag ?? computePartitionTag(targetOrigin),
              siteOrigin: partitionTag ? "https://cross-site.invalid" : targetOrigin,
            });
            const proxySelfOrigin = toProxyOrigin(
              targetOrigin,
              proxyPort,
              false,
              proxyScheme,
              sessionNonce,
              partitionTag,
            );
            const frameRegToken = this.mintFrameToken(proxySelfOrigin);
            rewritten = await rewriteHtml(text, {
              targetUrl,
              targetOrigin,
              proxyPort,
              hostOrigin: this.hostOrigin,
              preludeScriptUrl: "/__proxy_prelude.js",
              proxyScheme,
              sessionNonce,
              partitionTag,
              topSitePartitionTag,
              frameRegToken,
              preludeNonce,
              hashReplacements,
              initialCookies,
              spoofedNavigator: this.spoofedNavigator,
              jsCache: this.jsCache,
              rewriteSpecifier: specRewriter,
            });
          } else if (isCss) {
            rewritten = rewriteCss(text, targetUrl, proxyPort, proxyScheme, {
              sessionNonce,
              partitionTag,
            });
          } else {
            rewritten = this.jsCache.rewrite(text, {
              url: targetUrl,
              rewriteSpecifier: specRewriter,
            });
            if (isWorkerRequest) {
              // Static `import` declarations in module workers hoist above inline statements,
              // so load the worker prelude as the first static import when ESM syntax is present.
              if (/\bimport\b/.test(rewritten)) {
                rewritten =
                  `import ${JSON.stringify(`/__proxy_worker_prelude.js?url=${encodeURIComponent(targetUrl)}`)};\n` +
                  rewritten;
              } else {
                rewritten =
                  buildWorkerPrelude({
                    targetOrigin,
                    targetUrl,
                    proxyPort,
                    hostOrigin: this.hostOrigin,
                    proxyScheme,
                    sessionNonce,
                    partitionTag: partitionTag ?? undefined,
                  }) + rewritten;
              }
            }
          }

          const outHeaders = rewriteResponseHeaders(upstream.headers, {
            targetUrl,
            proxyPort,
            hostOrigin: this.hostOrigin,
            proxyScheme,
            sessionNonce,
            partitionTag,
            topSitePartitionTag,
            preludeNonce,
            hashReplacements,
            reqOriginHeader,
            stripContentEncoding: true,
            nonHttpOnlyRecords,
            coiMode: this.coiEnabled,
            isDocument: isEmbeddedDocument,
            isWorker: isWorkerRequest,
            isSameOriginRequest,
            plantSentinelCookie,
          });

          const outBuf = Buffer.from(rewritten, "utf8");
          outHeaders["content-length"] = String(outBuf.length);
          if (outHeaders["content-type"] && !/charset=/i.test(String(outHeaders["content-type"]))) {
            outHeaders["content-type"] = `${outHeaders["content-type"]}; charset=utf-8`;
          }

          if (!res.headersSent) res.writeHead(statusCode, outHeaders);
          res.end(outBuf);
        } catch (err) {
          if (!res.headersSent) {
            const msg = err instanceof Error ? err.message : String(err);
            res.writeHead(
              500,
              buildErrorCorsHeaders(reqOriginHeader, this._port.value, this.hostOrigin, this.sessionNonce),
            );
            res.end(`Proxy rewrite error: ${msg}`);
          } else {
            res.end();
          }
        } finally {
          if (upstream.via === "undici") {
            await upstream.pinnedAgent.close().catch(() => {});
          }
        }
        return;
      }

      const outHeaders = rewriteResponseHeaders(upstream.headers, {
        targetUrl,
        proxyPort,
        hostOrigin: this.hostOrigin,
        proxyScheme,
        sessionNonce,
        partitionTag,
        topSitePartitionTag,
        reqOriginHeader,
        stripContentEncoding: upstream.autoDecompressed,
        nonHttpOnlyRecords,
        coiMode: this.coiEnabled,
        isDocument: isEmbeddedDocument,
        isWorker: isWorkerRequest,
        isSameOriginRequest,
        plantSentinelCookie,
      });

      if (preserveBytes && typeof outHeaders.location === "string") {
        outHeaders.location = withIntegrityHint(outHeaders.location);
      }
      if (!res.headersSent) res.writeHead(statusCode, outHeaders);

      if (isNoBodyStatus) {
        try {
          if (upstream.via === "impit") await upstream.fetchRes.body?.cancel();
          else await upstream.undiciRes.body.dump();
        } catch {}
        if (upstream.via === "undici") {
          await upstream.pinnedAgent.close().catch(() => {});
        }
        res.end();
        return;
      }

      const rawBody = upstream.via === "impit" ? upstream.fetchRes.body : upstream.undiciRes.body;
      if (!rawBody) {
        if (upstream.via === "undici") {
          await upstream.pinnedAgent.close().catch(() => {});
        }
        res.end();
        return;
      }

      const nodeStream =
        typeof (rawBody as Readable).pipe === "function"
          ? (rawBody as Readable)
          : Readable.fromWeb(rawBody as Parameters<typeof Readable.fromWeb>[0]);

      const cleanupAgent = () => {
        if (upstream.via === "undici") {
          void upstream.pinnedAgent.close().catch(() => {});
        }
      };
      nodeStream.on("error", () => {
        cleanupAgent();
        if (!res.writableEnded) res.end();
      });
      nodeStream.on("end", cleanupAgent);
      res.on("close", () => {
        cleanupAgent();
        if (!nodeStream.destroyed) nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        const msg = err instanceof Error ? err.message : String(err);
        res.writeHead(
          500,
          buildErrorCorsHeaders(req.headers["origin"], this._port.value, this.hostOrigin, this.sessionNonce),
        );
        res.end(`Internal proxy error: ${msg}`);
      }
    }
  }

  private async handleWsUpgrade(
    req: http.IncomingMessage,
    socket: import("node:stream").Duplex,
    head: Buffer,
  ): Promise<void> {
    const wss = this.wss;
    if (!wss) {
      socket.destroy();
      return;
    }

    const decodedHost = decodeProxyHostInfo(req.headers.host || "", this.sessionNonce);
    if (!decodedHost) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    const { origin: targetOrigin, partitionTag } = decodedHost;

    // Require an authenticated proxy Origin header so sandboxed/null or foreign origins cannot forge same-origin WS
    const rawOrigin = req.headers["origin"];
    let source: ReturnType<typeof decodeProxyHostInfo> = null;
    if (typeof rawOrigin === "string" && rawOrigin.trim() && rawOrigin.trim().toLowerCase() !== "null") {
      try {
        const parsedOrigin = new URL(rawOrigin);
        const port = Number(parsedOrigin.port || (parsedOrigin.protocol === "https:" ? 443 : 80));
        if (port === this._port.value) {
          source = decodeProxyHostInfo(parsedOrigin.hostname, this.sessionNonce);
        }
      } catch {}
    }
    if (!source) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const decodedOrigin = source.origin;
    if (decodedOrigin.startsWith("https:") && targetOrigin.startsWith("http:")) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const httpUrl = `${targetOrigin}${req.url || "/"}`;
    const wsOrigin = targetOrigin.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    const targetWsUrl = `${wsOrigin}${req.url || "/"}`;

    const ssrf = await checkSsrf(targetWsUrl, this.ssrfPolicy);
    if (!ssrf.ok) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const upstreamHeaders: Record<string, string> = { origin: decodedOrigin };
    const cookieContext = {
      partitionTag: source.partitionTag ?? computePartitionTag(decodedOrigin),
      siteOrigin: source.partitionTag || partitionTag ? "https://cross-site.invalid" : decodedOrigin,
    };
    const jarCookie = this.cookieJar.getCookieHeader(httpUrl, cookieContext);
    if (jarCookie) upstreamHeaders["cookie"] = jarCookie;

    const protocols = req.headers["sec-websocket-protocol"]
      ? req.headers["sec-websocket-protocol"].split(",").map((s) => s.trim())
      : undefined;

    const upstreamWs = new WebSocket(targetWsUrl, protocols, {
      headers: upstreamHeaders,
      handshakeTimeout: 15_000,
      lookup: createPinnedLookup(ssrf.ips) as never,
    });

    let upgraded = false;

    socket.on("close", () => {
      if (!upgraded && upstreamWs.readyState === WebSocket.CONNECTING) {
        upstreamWs.terminate();
      }
    });

    upstreamWs.on("upgrade", (uRes) => {
      const sc = uRes.headers["set-cookie"];
      if (sc) {
        this.cookieJar.setFromResponse(httpUrl, Array.isArray(sc) ? sc : [sc], cookieContext);
      }
    });

    upstreamWs.on("unexpected-response", (_uReq, uRes) => {
      if (!upgraded && !socket.destroyed) {
        const safeMsg = String(uRes.statusMessage || "Bad Gateway").replace(/[\r\n]/g, "");
        socket.write(`HTTP/1.1 ${uRes.statusCode || 502} ${safeMsg}\r\n\r\n`);
        socket.destroy();
      }
    });

    upstreamWs.on("error", () => {
      if (!upgraded && !socket.destroyed) {
        socket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        socket.destroy();
      }
    });

    upstreamWs.on("open", () => {
      upgraded = true;
      wss.handleUpgrade(req, socket, head, (clientWs) => {
        clientWs.on("message", (data, isBinary) => {
          if (upstreamWs.readyState === WebSocket.OPEN) {
            upstreamWs.send(data, { binary: isBinary });
          }
        });

        upstreamWs.on("message", (data, isBinary) => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(data, { binary: isBinary });
          }
        });

        const closeBoth = (code?: number, reason?: Buffer) => {
          const safeCode =
            typeof code === "number" &&
            code >= 1000 &&
            code < 5000 &&
            code !== 1005 &&
            code !== 1006
              ? code
              : 1000;
          try {
            if (
              clientWs.readyState === WebSocket.OPEN ||
              clientWs.readyState === WebSocket.CONNECTING
            ) {
              clientWs.close(safeCode, reason);
            }
          } catch {}
          try {
            if (
              upstreamWs.readyState === WebSocket.OPEN ||
              upstreamWs.readyState === WebSocket.CONNECTING
            ) {
              upstreamWs.close(safeCode, reason);
            }
          } catch {}
        };

        clientWs.on("close", closeBoth);
        upstreamWs.on("close", closeBoth);
        clientWs.on("error", () => closeBoth(1011));
        upstreamWs.on("error", () => closeBoth(1011));
      });
    });
  }
}

export function resolveBrowserHostOrigin(
  target: Pick<http.Server, "address"> | number,
  host = "127.0.0.1",
): string | undefined {
  if (process.env.HARNESS_BROWSER_HOST_ORIGIN) return process.env.HARNESS_BROWSER_HOST_ORIGIN;
  const port =
    typeof target === "number"
      ? target
      : (() => {
          const address = target.address();
          return address && typeof address !== "string" ? address.port : undefined;
        })();
  if (port === undefined) return undefined;
  const browserHost =
    host === "127.0.0.1" || host === "0.0.0.0" || host === "::" ? "localhost" : host;
  const formattedHost =
    browserHost.includes(":") && !browserHost.startsWith("[")
      ? `[${browserHost}]`
      : browserHost;
  return `http://${formattedHost}:${port}`;
}

export function resolveHostFrameCsp(
  proxy?: Pick<BrowserProxyService, "getSessionNonce" | "port">,
): string {
  const nonce = proxy?.getSessionNonce().toLowerCase();
  const port = proxy?.port.value ?? 0;
  return port > 0 && nonce
    ? `frame-src 'self' http://*.${nonce}.proxy.localhost:${port} https://*.${nonce}.proxy.localhost:${port} blob: data:`
    : "frame-src 'self' http://*.proxy.localhost:* https://*.proxy.localhost:* blob: data:";
}
