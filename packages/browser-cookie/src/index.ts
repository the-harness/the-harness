import net from "node:net";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { SecretStorageService } from "@harness/secret-storage";
import { SqliteService } from "@harness/sqlite";
import { shallowRef, type Ref } from "reactivity";
import { getDomain, getPublicSuffix } from "tldts";
import type {
  ClientCookieSyncRecord,
  CookieImportRecord,
  CookieJarStats,
  CookieRecord,
  CookieRequestContext,
  CookieSameSite,
} from "./contract.ts";
import { decryptValue, encryptValue, loadOrCreateDek } from "./crypto.ts";
import { browserCookiesTable } from "./schema.ts";

export type {
  ClientCookieSyncRecord,
  CookieImportRecord,
  CookieJarStats,
  CookieRecord,
  CookieRequestContext,
  CookieSameSite,
} from "./contract.ts";

const SECRET_EXTENSION_ID = "@harness/browser-cookie";
const SECRET_DEK_KEY = "cookie-dek";
const MAX_AGE_RE = /^-?\d+$/;

interface CookieRow {
  readonly key: string;
  readonly name: string;
  readonly value_enc: string;
  readonly domain: string;
  readonly host_only: number;
  readonly path: string;
  readonly expires_at: number | null;
  readonly secure: number;
  readonly http_only: number;
  readonly same_site: string;
  readonly updated_at: number;
}

function normalizeDomain(d: string): string {
  return d.trim().replace(/^\.+/, "").toLowerCase();
}

function isPublicSuffixDomain(domain: string): boolean {
  if (!domain || net.isIP(domain) !== 0) return false;
  if (domain === "localhost" || domain.endsWith(".localhost")) return false;
  const suffix = getPublicSuffix(domain, { allowPrivateDomains: true });
  return Boolean(suffix && suffix.toLowerCase() === domain.toLowerCase());
}

function domainMatches(reqHost: string, cookieDomain: string, hostOnly: boolean): boolean {
  const h = reqHost.toLowerCase();
  const d = cookieDomain.toLowerCase();
  if (hostOnly) return h === d;
  return h === d || h.endsWith("." + d);
}

function defaultPath(reqPathname: string): string {
  if (!reqPathname || !reqPathname.startsWith("/")) return "/";
  if (reqPathname === "/") return "/";
  const idx = reqPathname.lastIndexOf("/");
  if (idx <= 0) return "/";
  return reqPathname.slice(0, idx);
}

function pathMatches(reqPath: string, cookiePath: string): boolean {
  if (reqPath === cookiePath) return true;
  if (reqPath.startsWith(cookiePath)) {
    if (cookiePath.endsWith("/")) return true;
    if (reqPath[cookiePath.length] === "/") return true;
  }
  return false;
}

function getSiteRegistrableDomain(hostname: string): string {
  const h = hostname.toLowerCase();
  if (h === "localhost" || net.isIP(h) !== 0) return h;
  return getDomain(h, { allowPrivateDomains: true }) ?? h;
}

function isCrossSiteRequest(reqUrl: URL, siteOrigin: string | undefined): boolean {
  if (!siteOrigin) return false;
  let initiator: URL;
  try {
    initiator = new URL(siteOrigin);
  } catch {
    return false;
  }
  if (initiator.protocol !== reqUrl.protocol) return true;
  return getSiteRegistrableDomain(initiator.hostname) !== getSiteRegistrableDomain(reqUrl.hostname);
}

function normalizeSameSite(val: string | undefined): CookieSameSite {
  const lower = (val ?? "").toLowerCase();
  if (lower === "strict") return "Strict";
  if (lower === "none") return "None";
  return "Lax";
}

function cookieKey(c: CookieRecord): string {
  return JSON.stringify([c.partitionTag ?? null, c.domain, c.hostOnly, c.path, c.name]);
}

function parseSetCookieHeader(raw: string, reqUrl: string, context: CookieRequestContext): CookieRecord | null {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw.split(";");
  const first = parts[0].trim();
  const eqIdx = first.indexOf("=");
  if (eqIdx <= 0) return null;

  const name = first.slice(0, eqIdx).trim();
  const value = first.slice(eqIdx + 1).trim();
  if (!name) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(reqUrl);
  } catch {
    return null;
  }

  const reqHost = parsedUrl.hostname.toLowerCase();
  const isHttps = parsedUrl.protocol === "https:";

  let domain = reqHost;
  let hostOnly = true;
  let cookiePath = defaultPath(parsedUrl.pathname);
  let expiresAt: number | null = null;
  let secure = false;
  let httpOnly = false;
  let partitioned = false;
  let sameSite: CookieSameSite = "Lax";

  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i].trim();
    if (!attr) continue;
    const idx = attr.indexOf("=");
    const k = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
    const v = idx === -1 ? "" : attr.slice(idx + 1).trim();

    if (k === "domain" && v) {
      const norm = normalizeDomain(v);
      if (!norm || isPublicSuffixDomain(norm) || !domainMatches(reqHost, norm, false)) {
        return null;
      }
      domain = norm;
      hostOnly = false;
    } else if (k === "path" && v && v.startsWith("/")) {
      cookiePath = v;
    } else if (k === "max-age") {
      if (MAX_AGE_RE.test(v)) {
        const secs = Number(v);
        if (Number.isSafeInteger(secs)) {
          expiresAt = secs <= 0 ? 0 : Date.now() + secs * 1000;
        }
      }
    } else if (k === "expires" && v && expiresAt === null) {
      const ts = Date.parse(v);
      if (!Number.isNaN(ts)) {
        expiresAt = ts;
      }
    } else if (k === "secure") {
      secure = true;
    } else if (k === "partitioned") {
      partitioned = true;
    } else if (k === "httponly") {
      httpOnly = true;
    } else if (k === "samesite" && v) {
      sameSite = normalizeSameSite(v);
    }
  }

  if (secure && !isHttps) return null;
  if (partitioned && (!secure || !context.partitionTag || !/^t-[0-9a-f]{16}$/.test(context.partitionTag))) {
    return null;
  }
  if (sameSite !== "None" && !context.isTopLevelNavigation && isCrossSiteRequest(parsedUrl, context.siteOrigin)) {
    return null;
  }
  if (sameSite === "None" && !secure) {
    return null;
  }

  if (name.startsWith("__Host-")) {
    if (!isHttps || !secure || !hostOnly || cookiePath !== "/") return null;
    domain = reqHost;
    hostOnly = true;
    cookiePath = "/";
    secure = true;
  } else if (name.startsWith("__Secure-")) {
    if (!isHttps || !secure) return null;
  }

  return {
    name,
    value,
    domain,
    hostOnly,
    path: cookiePath,
    expiresAt,
    secure,
    httpOnly,
    sameSite,
    partitionTag: partitioned ? context.partitionTag : undefined,
    updatedAt: Date.now(),
  };
}

export class BrowserCookieService {
  private readonly sqlite: SqliteService;
  private readonly secretStorage: SecretStorageService | undefined;
  private readonly cookies = new Map<string, CookieRecord>();
  private readonly _stats = shallowRef<CookieJarStats>({
    total: 0,
    domainCount: 0,
    domains: [],
  });
  private dek: Buffer | null = null;

  readonly stats: Readonly<Ref<CookieJarStats>> = this._stats;

  constructor() {
    this.sqlite = inject(SqliteService);
    this.secretStorage = optionalInject(SecretStorageService);

    onServiceInit(async () => {
      await this.sqlite.ensureTable(browserCookiesTable);
      this.dek = loadOrCreateDek(this.secretStorage, SECRET_EXTENSION_ID, SECRET_DEK_KEY);

      const rows = await this.sqlite.read<CookieRow>(
        "SELECT key, name, value_enc, domain, host_only, path, expires_at, secure, http_only, same_site, updated_at FROM browser_cookies",
      );

      const now = Date.now();
      for (const row of rows) {
        if (row.expires_at !== null && row.expires_at <= now) {
          this.sqlite.write("DELETE FROM browser_cookies WHERE key = ?", row.key);
          continue;
        }
        try {
          // Unscoped legacy keys cannot distinguish imported CHIPS from ordinary cookies.
          if (!row.key.startsWith("[")) continue;
          const [partitionTag] = JSON.parse(row.key);
          const value = decryptValue(row.value_enc, this.dek);
          const record: CookieRecord = {
            partitionTag: partitionTag ?? undefined,
            name: row.name,
            value,
            domain: row.domain,
            hostOnly: row.host_only !== 0,
            path: row.path,
            expiresAt: row.expires_at,
            secure: row.secure !== 0,
            httpOnly: row.http_only !== 0,
            sameSite: normalizeSameSite(row.same_site),
            updatedAt: row.updated_at,
          };
          if (cookieKey(record) === row.key) this.cookies.set(row.key, record);
        } catch {
          // Ignore unreadable keys and ciphertext.
        }
      }
      this.refreshStats();
    });
  }

  private requireDek(): Buffer {
    if (!this.dek) {
      throw new Error("BrowserCookieService not initialized; await scope.ready() before use");
    }
    return this.dek;
  }

  private refreshStats(): void {
    const byDomain = new Map<string, number>();
    for (const c of this.cookies.values()) {
      byDomain.set(c.domain, (byDomain.get(c.domain) ?? 0) + 1);
    }
    const domains = Array.from(byDomain.entries())
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));
    this._stats.value = {
      total: this.cookies.size,
      domainCount: domains.length,
      domains,
    };
  }

  private persistUpsert(key: string, record: CookieRecord): void {
    const valueEnc = encryptValue(record.value, this.requireDek());
    this.sqlite.write(
      `INSERT INTO browser_cookies (key, name, value_enc, domain, host_only, path, expires_at, secure, http_only, same_site, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_enc = excluded.value_enc,
         expires_at = excluded.expires_at,
         secure = excluded.secure,
         http_only = excluded.http_only,
         same_site = excluded.same_site,
         updated_at = excluded.updated_at`,
      key,
      record.name,
      valueEnc,
      record.domain,
      record.hostOnly ? 1 : 0,
      record.path,
      record.expiresAt,
      record.secure ? 1 : 0,
      record.httpOnly ? 1 : 0,
      record.sameSite,
      record.updatedAt,
    );
  }

  private persistDelete(key: string): void {
    this.sqlite.write("DELETE FROM browser_cookies WHERE key = ?", key);
  }

  private overlaysSecureCookie(cookie: CookieRecord, url: string): boolean {
    if (new URL(url).protocol === "https:") return false;
    const now = Date.now();
    for (const c of this.cookies.values()) {
      if (
        c.partitionTag === cookie.partitionTag &&
        c.secure &&
        (c.expiresAt === null || c.expiresAt > now) &&
        c.name === cookie.name &&
        (domainMatches(cookie.domain, c.domain, false) || domainMatches(c.domain, cookie.domain, false)) &&
        pathMatches(cookie.path, c.path)
      ) {
        return true;
      }
    }
    return false;
  }

  setFromResponse(
    reqUrl: string,
    headers: readonly string[],
    context: CookieRequestContext = {},
  ): readonly ClientCookieSyncRecord[] {
    if (!headers || headers.length === 0) {
      return [];
    }
    const nonHttpOnlyRecords: ClientCookieSyncRecord[] = [];
    const now = Date.now();
    let changed = false;

    for (const raw of headers) {
      const parsed = parseSetCookieHeader(raw, reqUrl, context);
      if (!parsed || this.overlaysSecureCookie(parsed, reqUrl)) continue;
      const key = cookieKey(parsed);

      if (parsed.expiresAt !== null && parsed.expiresAt <= now) {
        if (this.cookies.has(key)) {
          this.persistDelete(key);
          this.cookies.delete(key);
          changed = true;
        }
      } else {
        this.persistUpsert(key, parsed);
        this.cookies.set(key, parsed);
        changed = true;
      }

      if (!parsed.httpOnly) {
        nonHttpOnlyRecords.push({
          name: parsed.name,
          value: parsed.value,
          domain: parsed.domain,
          hostOnly: parsed.hostOnly,
          path: parsed.path,
          expiresAt: parsed.expiresAt,
        });
      }
    }

    if (changed) this.refreshStats();
    return nonHttpOnlyRecords;
  }

  setFromClient(originUrl: string, rawCookie: string, context: CookieRequestContext = {}): boolean {
    const parsed = parseSetCookieHeader(rawCookie, originUrl, context);
    if (!parsed) return false;
    if (parsed.httpOnly) return false;
    if (this.overlaysSecureCookie(parsed, originUrl)) return false;
    if (parsed.name.startsWith("__Host-")) return false;

    const key = cookieKey(parsed);
    const existing = this.cookies.get(key);
    if (existing?.httpOnly) return false;

    for (const c of this.cookies.values()) {
      if (
        c.partitionTag === parsed.partitionTag &&
        c.httpOnly &&
        c.name === parsed.name &&
        (domainMatches(parsed.domain, c.domain, c.hostOnly) ||
          domainMatches(c.domain, parsed.domain, parsed.hostOnly)) &&
        (pathMatches(parsed.path, c.path) || pathMatches(c.path, parsed.path))
      ) {
        return false;
      }
    }

    const now = Date.now();
    if (parsed.expiresAt !== null && parsed.expiresAt <= now) {
      if (this.cookies.has(key)) {
        this.persistDelete(key);
        this.cookies.delete(key);
        this.refreshStats();
      }
    } else {
      this.persistUpsert(key, parsed);
      this.cookies.set(key, parsed);
      this.refreshStats();
    }
    return true;
  }

  getCookieHeader(reqUrl: string, context: CookieRequestContext = {}): string {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(reqUrl);
    } catch {
      return "";
    }

    const reqHost = parsedUrl.hostname.toLowerCase();
    const reqPath = parsedUrl.pathname || "/";
    const isHttps = parsedUrl.protocol === "https:";
    const now = Date.now();
    const isCrossSite = isCrossSiteRequest(parsedUrl, context.siteOrigin);
    const method = (context.method ?? "GET").toUpperCase();
    const isSafeMethod = method === "GET" || method === "HEAD" || method === "OPTIONS";
    const isTopLevelNav = Boolean(context.isTopLevelNavigation);

    const matched: CookieRecord[] = [];
    let pruned = false;
    for (const [k, c] of this.cookies.entries()) {
      if (c.expiresAt !== null && c.expiresAt <= now) {
        this.persistDelete(k);
        this.cookies.delete(k);
        pruned = true;
        continue;
      }
      if (c.partitionTag && c.partitionTag !== context.partitionTag) continue;
      if (c.secure && !isHttps) continue;
      if (!domainMatches(reqHost, c.domain, c.hostOnly)) continue;
      if (!pathMatches(reqPath, c.path)) continue;

      if (isCrossSite) {
        if (c.sameSite === "Strict") continue;
        if (c.sameSite === "Lax" && !(isTopLevelNav && isSafeMethod)) continue;
      }
      matched.push(c);
    }

    if (pruned) this.refreshStats();
    matched.sort((a, b) => b.path.length - a.path.length || b.updatedAt - a.updatedAt);
    if (matched.length === 0) return "";
    return matched.map((c) => `${c.name}=${c.value}`).join("; ");
  }

  getClientCookies(reqUrl: string, context: CookieRequestContext = {}): readonly ClientCookieSyncRecord[] {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(reqUrl);
    } catch {
      return [];
    }

    const reqHost = parsedUrl.hostname.toLowerCase();
    const reqPath = parsedUrl.pathname || "/";
    const isHttps = parsedUrl.protocol === "https:";
    const now = Date.now();
    const isCrossSite = isCrossSiteRequest(parsedUrl, context.siteOrigin);

    const matched: CookieRecord[] = [];
    let pruned = false;
    for (const [k, c] of this.cookies.entries()) {
      if (c.expiresAt !== null && c.expiresAt <= now) {
        this.persistDelete(k);
        this.cookies.delete(k);
        pruned = true;
        continue;
      }
      if (c.httpOnly || (isCrossSite && c.sameSite !== "None")) continue;
      if (c.partitionTag && c.partitionTag !== context.partitionTag) continue;
      if (c.secure && !isHttps) continue;
      if (!domainMatches(reqHost, c.domain, c.hostOnly)) continue;
      if (!pathMatches(reqPath, c.path)) continue;
      matched.push(c);
    }

    if (pruned) this.refreshStats();
    matched.sort((a, b) => b.path.length - a.path.length || b.updatedAt - a.updatedAt);
    const seen = new Set<string>();
    const result: ClientCookieSyncRecord[] = [];
    for (const c of matched) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      result.push({
        name: c.name,
        value: c.value,
        domain: c.domain,
        hostOnly: c.hostOnly,
        path: c.path,
        expiresAt: c.expiresAt,
      });
    }
    return result;
  }

  import(records: readonly CookieImportRecord[]): number {
    if (!Array.isArray(records) || records.length === 0) {
      return 0;
    }
    const now = Date.now();
    let imported = 0;

    for (const r of records) {
      if (!r || !r.name || !r.domain) continue;
      if (r.expiresAt !== null && r.expiresAt !== undefined && r.expiresAt <= now) continue;

      const normDomain = normalizeDomain(r.domain);
      if (!normDomain || isPublicSuffixDomain(normDomain)) continue;

      if (r.partitionTag !== undefined && (!r.secure || !/^t-[0-9a-f]{16}$/.test(r.partitionTag))) continue;
      const normalized: CookieRecord = {
        partitionTag: r.partitionTag,
        name: String(r.name),
        value: String(r.value ?? ""),
        domain: normDomain,
        hostOnly: Boolean(r.hostOnly),
        path: r.path && r.path.startsWith("/") ? r.path : "/",
        expiresAt: r.expiresAt ?? null,
        secure: Boolean(r.secure),
        httpOnly: Boolean(r.httpOnly),
        sameSite: normalizeSameSite(r.sameSite),
        updatedAt: r.updatedAt ?? now,
      };
      const key = cookieKey(normalized);
      this.persistUpsert(key, normalized);
      this.cookies.set(key, normalized);
      imported++;
    }

    if (imported > 0) this.refreshStats();
    return imported;
  }

  listCookies(): readonly CookieRecord[] {
    const now = Date.now();
    const out: CookieRecord[] = [];
    for (const c of this.cookies.values()) {
      if (c.partitionTag) continue;
      if (c.expiresAt !== null && c.expiresAt <= now) continue;
      out.push(c);
    }
    return out;
  }

  clear(domain?: string, context?: CookieRequestContext): void {
    if (!domain && !context) {
      this.sqlite.write("DELETE FROM browser_cookies");
      this.cookies.clear();
      this.refreshStats();
      return;
    }
    const norm = normalizeDomain(domain ?? "");
    const keysToDelete: string[] = [];
    for (const [k, c] of this.cookies.entries()) {
      if (context && c.partitionTag && c.partitionTag !== context.partitionTag) continue;
      if (!norm || c.domain === norm || c.domain.endsWith("." + norm)) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      this.persistDelete(k);
      this.cookies.delete(k);
    }
    if (keysToDelete.length > 0) this.refreshStats();
  }
}
