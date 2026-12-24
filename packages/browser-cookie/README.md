```ts
type CookieSameSite = "Strict" | "Lax" | "None";

interface CookieRecord {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly hostOnly: boolean;
  readonly path: string;
  readonly expiresAt: number | null; // Unix ms, null for session cookies
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: CookieSameSite;
  readonly partitionTag?: string; // CHIPS top-level site partition
  readonly updatedAt: number;
}

type CookieImportRecord = Omit<CookieRecord, "updatedAt"> & {
  readonly updatedAt?: number;
};

interface ClientCookieSyncRecord {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly hostOnly: boolean;
  readonly path: string;
  readonly expiresAt: number | null;
}

interface CookieRequestContext {
  readonly partitionTag?: string; // Missing context excludes partitioned cookies
  readonly isTopLevelNavigation?: boolean;
  readonly siteOrigin?: string; // Initiator upstream origin for SameSite evaluation
  readonly method?: string;
}

interface CookieJarStats {
  readonly total: number;
  readonly domainCount: number;
  readonly domains: ReadonlyArray<{ readonly domain: string; readonly count: number }>;
}

class BrowserCookieService {
  readonly stats: Readonly<Ref<CookieJarStats>>; // Reactive cookie jar summary
  setFromResponse(reqUrl: string, headers: readonly string[], context?: CookieRequestContext): readonly ClientCookieSyncRecord[]; // Parses RFC 6265bis Set-Cookie headers into memory + encrypted SQLite
  setFromClient(originUrl: string, rawCookie: string, context?: CookieRequestContext): boolean; // Applies guest document.cookie write; rejects HttpOnly/Secure-on-HTTP/__Host-/PSL violations
  getCookieHeader(reqUrl: string, context?: CookieRequestContext): string; // Builds outbound Cookie header (longest-path first, SameSite enforced)
  getClientCookies(reqUrl: string, context?: CookieRequestContext): readonly ClientCookieSyncRecord[]; // Returns non-HttpOnly cookies matching reqUrl for virtual document.cookie
  import(records: readonly CookieImportRecord[]): number; // Bulk-imports cookies and returns imported count
  listCookies(): readonly CookieRecord[]; // Returns all non-partitioned, non-expired cookies
  clear(domain?: string, context?: CookieRequestContext): void; // Restrict site clears to unpartitioned cookies and the current partition
}
```
