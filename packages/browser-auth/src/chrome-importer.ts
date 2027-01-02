import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { getDomain } from "tldts";
import type { CookieImportRecord, CookieSameSite } from "@harness/browser-cookie/contract";
import type { BrowserKind, ChromeProfileInfo, ChromeSiteSummary } from "./contract.ts";

const execFileAsync = promisify(execFile);

const CHROME_EPOCH_OFFSET_SECONDS = 11644473600n;
const MAC_PBKDF2_SALT = "saltysalt";
const MAC_PBKDF2_ITERATIONS = 1003;
const MAC_PBKDF2_KEYLEN = 16;
const MAC_AES_IV = Buffer.alloc(16, 0x20);
const CHROME_V24_HOST_HASH_VERSION = 24;
const SCRATCH_ROOT_NAME = "in-app-browser-chrome-tmp";
const STALE_TEMP_AGE_MS = 5 * 60 * 1000;

export interface ImportedChromePassword {
  readonly origin: string;
  readonly hostname: string;
  readonly username: string;
  readonly password: string;
}

export function platformSupport(): {
  readonly platform: string;
  readonly supported: boolean;
  readonly method: string;
  readonly notes: string;
} {
  const platform = process.platform;
  if (platform === "darwin") {
    return {
      platform,
      supported: true,
      method: "macOS Keychain (Chrome Safe Storage) + v10 AES-128-CBC + v130+ SHA256(host_key) prefix",
      notes: 'Requires one-time user Keychain authorization for "Chrome Safe Storage" at interactive runtime.',
    };
  }
  if (platform === "win32") {
    // Windows Chrome v127+ enforces App-Bound Encryption (ABE / v20) via an elevated COM service.
    return {
      platform,
      supported: false,
      method: "Windows DPAPI / App-Bound Encryption (v20)",
      notes: "Windows Chrome v127+ enforces App-Bound Encryption (ABE / v20); direct offline decryption is unsupported.",
    };
  }
  return {
    platform,
    supported: false,
    method: "Linux libsecret/kwallet (v11) or peanuts (v10)",
    notes: "Only macOS Keychain decryption is implemented.",
  };
}

export function getDefaultChromeUserDataDir(): string {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Google", "Chrome");
  }
  if (process.platform === "win32") {
    return path.join(
      process.env["LOCALAPPDATA"] || path.join(home, "AppData", "Local"),
      "Google",
      "Chrome",
      "User Data",
    );
  }
  return path.join(home, ".config", "google-chrome");
}

export function getDefaultEdgeUserDataDir(): string {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Microsoft Edge");
  }
  if (process.platform === "win32") {
    return path.join(
      process.env["LOCALAPPDATA"] || path.join(home, "AppData", "Local"),
      "Microsoft",
      "Edge",
      "User Data",
    );
  }
  return path.join(home, ".config", "microsoft-edge");
}

export function getDefaultFirefoxRootDir(): string {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Firefox");
  }
  if (process.platform === "win32") {
    return path.join(
      process.env["APPDATA"] || path.join(home, "AppData", "Roaming"),
      "Mozilla",
      "Firefox",
    );
  }
  return path.join(home, ".mozilla", "firefox");
}

export function detectBrowserKindForProfile(profileDir: string): BrowserKind {
  if (
    fs.existsSync(path.join(profileDir, "cookies.sqlite")) &&
    !fs.existsSync(path.join(profileDir, "Cookies"))
  ) {
    return "firefox";
  }
  const normalized = profileDir.toLowerCase();
  if (normalized.includes("microsoft edge") || normalized.includes("microsoft-edge")) {
    return "edge";
  }
  if (normalized.includes("firefox")) {
    return "firefox";
  }
  return "chrome";
}

export function getChromeScratchRoot(): string {
  const scratchRoot = path.join(os.tmpdir(), SCRATCH_ROOT_NAME);
  fs.mkdirSync(scratchRoot, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(scratchRoot, 0o700);
  } catch {}
  return scratchRoot;
}

export function sweepStaleTempCopies(
  maxAgeMs = STALE_TEMP_AGE_MS,
  scratchRoot = getChromeScratchRoot(),
): number {
  if (!fs.existsSync(scratchRoot)) return 0;
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  try {
    const entries = fs.readdirSync(scratchRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("chrome-auth-")) continue;
      const fullPath = path.join(scratchRoot, entry.name);
      try {
        const st = fs.statSync(fullPath);
        if (st.mtimeMs < cutoff) {
          fs.rmSync(fullPath, { recursive: true, force: true });
          removed++;
        }
      } catch {}
    }
  } catch {}
  return removed;
}

interface LocalStateProfileMeta {
  readonly name?: string;
  readonly shortcut_name?: string;
  readonly gaia_name?: string;
  readonly user_name?: string;
}

function listChromiumProfilesInDir(
  baseDir: string,
  browser: "chrome" | "edge",
): readonly ChromeProfileInfo[] {
  if (!baseDir || !fs.existsSync(baseDir)) return [];

  let infoCache: Record<string, LocalStateProfileMeta> = {};
  const localStatePath = path.join(baseDir, "Local State");
  if (fs.existsSync(localStatePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(localStatePath, "utf8")) as {
        profile?: { info_cache?: Record<string, LocalStateProfileMeta> };
      };
      infoCache = parsed?.profile?.info_cache ?? {};
    } catch {
      infoCache = {};
    }
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const profiles: ChromeProfileInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirName = entry.name;
    const isProfileDir =
      dirName === "Default" ||
      /^Profile \d+$/.test(dirName) ||
      Object.prototype.hasOwnProperty.call(infoCache, dirName);
    if (!isProfileDir) continue;

    const profileDir = path.join(baseDir, dirName);
    const hasCookies = fs.existsSync(path.join(profileDir, "Cookies"));
    const hasPasswords = fs.existsSync(path.join(profileDir, "Login Data"));
    if (!hasCookies && !hasPasswords && !infoCache[dirName]) continue;

    const meta = infoCache[dirName] ?? {};
    profiles.push({
      id: dirName,
      name: meta.name || meta.shortcut_name || dirName,
      dir: profileDir,
      browser,
      gaiaName: meta.gaia_name ?? null,
      userName: meta.user_name ?? null,
      hasCookies,
      hasPasswords,
    });
  }

  profiles.sort((a, b) => {
    if (a.id === "Default") return -1;
    if (b.id === "Default") return 1;
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  return profiles;
}

export function listFirefoxProfiles(firefoxRoot = getDefaultFirefoxRootDir()): readonly ChromeProfileInfo[] {
  if (!firefoxRoot || !fs.existsSync(firefoxRoot)) return [];

  const profiles: ChromeProfileInfo[] = [];
  const seenDirs = new Set<string>();

  const iniPath = path.join(firefoxRoot, "profiles.ini");
  if (fs.existsSync(iniPath)) {
    try {
      const text = fs.readFileSync(iniPath, "utf8");
      const sections: Array<Record<string, string>> = [];
      let current: Record<string, string> | null = null;
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#") || line.startsWith(";")) continue;
        if (line.startsWith("[") && line.endsWith("]")) {
          const sectionName = line.slice(1, -1);
          current = /^Profile\d+$/i.test(sectionName) ? {} : null;
          if (current) sections.push(current);
          continue;
        }
        if (!current) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx > 0) {
          current[line.slice(0, eqIdx).trim()] = line.slice(eqIdx + 1).trim();
        }
      }

      for (const sec of sections) {
        const relPath = sec["Path"];
        if (!relPath) continue;
        const isRelative = sec["IsRelative"] !== "0";
        const resolved = isRelative ? path.join(firefoxRoot, relPath) : relPath;
        if (!fs.existsSync(resolved) || seenDirs.has(resolved)) continue;
        const hasCookies = fs.existsSync(path.join(resolved, "cookies.sqlite"));
        if (!hasCookies) continue;
        seenDirs.add(resolved);
        const dirBase = path.basename(resolved);
        profiles.push({
          id: dirBase,
          name: sec["Name"] || dirBase,
          dir: resolved,
          browser: "firefox",
          gaiaName: null,
          userName: null,
          hasCookies,
          hasPasswords: false,
        });
      }
    } catch {
      // Fall through to directory scan.
    }
  }

  const profilesDir = path.join(firefoxRoot, "Profiles");
  if (fs.existsSync(profilesDir)) {
    try {
      for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const resolved = path.join(profilesDir, entry.name);
        if (seenDirs.has(resolved)) continue;
        const hasCookies = fs.existsSync(path.join(resolved, "cookies.sqlite"));
        if (!hasCookies) continue;
        seenDirs.add(resolved);
        profiles.push({
          id: entry.name,
          name: entry.name,
          dir: resolved,
          browser: "firefox",
          gaiaName: null,
          userName: null,
          hasCookies,
          hasPasswords: false,
        });
      }
    } catch {}
  }

  return profiles;
}

export function listChromeProfiles(baseDir?: string): readonly ChromeProfileInfo[] {
  if (baseDir !== undefined) {
    return listChromiumProfilesInDir(baseDir, "chrome");
  }
  return [
    ...listChromiumProfilesInDir(getDefaultChromeUserDataDir(), "chrome"),
    ...listChromiumProfilesInDir(getDefaultEdgeUserDataDir(), "edge"),
    ...listFirefoxProfiles(getDefaultFirefoxRootDir()),
  ];
}

export function deriveMacChromeKey(password: string | Buffer): Buffer {
  return crypto.pbkdf2Sync(
    password,
    MAC_PBKDF2_SALT,
    MAC_PBKDF2_ITERATIONS,
    MAC_PBKDF2_KEYLEN,
    "sha1",
  );
}

export function encryptChromeValue(
  plaintext: string | Buffer,
  derivedKey: Buffer,
  options: { readonly hostKey?: string } = {},
): Buffer {
  const valueBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), "utf8");
  const payload =
    options.hostKey !== undefined
      ? Buffer.concat([crypto.createHash("sha256").update(options.hostKey, "utf8").digest(), valueBuf])
      : valueBuf;

  const cipher = crypto.createCipheriv("aes-128-cbc", derivedKey, MAC_AES_IV);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([Buffer.from("v10", "ascii"), encrypted]);
}

export function decryptChromeValue(
  encryptedBuf: Buffer | Uint8Array | null | undefined,
  derivedKey: Buffer,
  options: { readonly stripHostHashPrefix?: boolean; readonly hostKey?: string } = {},
): string {
  if (!encryptedBuf || encryptedBuf.length === 0) return "";

  const buf = Buffer.isBuffer(encryptedBuf) ? encryptedBuf : Buffer.from(encryptedBuf);
  if (buf.length === 0) return "";

  const prefix = buf.subarray(0, 3).toString("ascii");
  if (prefix === "v20") {
    throw new Error("Unsupported Chrome App-Bound Encryption (v20) payload");
  }
  if (prefix !== "v10" && prefix !== "v11") {
    return buf.toString("utf8");
  }

  const ciphertext = buf.subarray(3);
  if (ciphertext.length === 0) return "";

  const decipher = crypto.createDecipheriv("aes-128-cbc", derivedKey, MAC_AES_IV);
  decipher.setAutoPadding(true);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  if (options.stripHostHashPrefix) {
    if (decrypted.length < 32) {
      throw new Error("Decrypted Chrome v24+ cookie shorter than 32-byte host_key SHA-256 prefix");
    }
    if (options.hostKey !== undefined) {
      const expectedHash = crypto.createHash("sha256").update(options.hostKey, "utf8").digest();
      const actualHash = decrypted.subarray(0, 32);
      if (!crypto.timingSafeEqual(expectedHash, actualHash)) {
        throw new Error(`Chrome v24+ host_key SHA-256 prefix mismatch for host_key="${options.hostKey}"`);
      }
    }
    return decrypted.subarray(32).toString("utf8");
  }

  return decrypted.toString("utf8");
}

export function chromeEpochToUnixMs(chromeMicroseconds: bigint | number | null | undefined): number | null {
  if (chromeMicroseconds === null || chromeMicroseconds === undefined) return null;
  const micro =
    typeof chromeMicroseconds === "bigint"
      ? chromeMicroseconds
      : BigInt(Math.trunc(chromeMicroseconds));
  if (micro <= 0n) return null;

  const unixMicro = micro - CHROME_EPOCH_OFFSET_SECONDS * 1_000_000n;
  if (unixMicro <= 0n) return 0;
  return Number(unixMicro / 1000n);
}

export function unixMsToChromeEpoch(unixMs: number | null | undefined): bigint {
  if (unixMs === null || unixMs === undefined) return 0n;
  const ms = BigInt(Math.trunc(unixMs));
  return (ms + CHROME_EPOCH_OFFSET_SECONDS * 1000n) * 1000n;
}

function mapChromeSameSite(value: unknown): CookieSameSite {
  switch (Number(value)) {
    case 0:
      return "None";
    case 1:
      return "Lax";
    case 2:
      return "Strict";
    default:
      return "Lax";
  }
}

function matchesDomainFilter(hostname: string, domains: readonly string[] | undefined): boolean {
  if (!domains || domains.length === 0) return true;
  const normalizedHost = hostname.replace(/^\.+/, "").toLowerCase();
  if (!normalizedHost) return false;
  for (const d of domains) {
    const target = d.replace(/^\.+/, "").toLowerCase();
    if (!target) continue;
    if (normalizedHost === target || normalizedHost.endsWith("." + target)) {
      return true;
    }
  }
  return false;
}

function withTempSqliteCopy<T>(sourceDbPath: string, fn: (db: DatabaseSync) => T): T {
  if (!fs.existsSync(sourceDbPath)) {
    throw new Error(`SQLite database not found: ${sourceDbPath}`);
  }

  const scratchRoot = getChromeScratchRoot();
  sweepStaleTempCopies(STALE_TEMP_AGE_MS, scratchRoot);

  const tmpDir = fs.mkdtempSync(path.join(scratchRoot, "chrome-auth-"));
  try {
    fs.chmodSync(tmpDir, 0o700);
  } catch {}

  const tmpDbPath = path.join(tmpDir, path.basename(sourceDbPath));
  try {
    fs.copyFileSync(sourceDbPath, tmpDbPath);
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = sourceDbPath + suffix;
      if (fs.existsSync(sidecar)) {
        fs.copyFileSync(sidecar, tmpDbPath + suffix);
      }
    }

    // Open temp copy read-write so SQLite can process uncheckpointed -wal sidecars cleanly
    const db = new DatabaseSync(tmpDbPath, { readBigInts: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

interface ChromeCookieRow {
  readonly host_key: string;
  readonly name: string;
  readonly value: string;
  readonly encrypted_value: Uint8Array | null;
  readonly path: string;
  readonly expires_utc: bigint | number | null;
  readonly is_secure: bigint | number;
  readonly is_httponly: bigint | number;
  readonly samesite: bigint | number;
  readonly has_expires: bigint | number | undefined;
}

export function importChromeCookies(options: {
  readonly profileDir: string;
  readonly password: string | Buffer;
  readonly domains?: readonly string[];
}): readonly CookieImportRecord[] {
  const callerSuppliedKey =
    Buffer.isBuffer(options.password) && options.password.length === MAC_PBKDF2_KEYLEN;
  const derivedKey = callerSuppliedKey
    ? Buffer.from(options.password)
    : deriveMacChromeKey(options.password);
  const cookiesDbPath = path.join(options.profileDir, "Cookies");

  try {
    return withTempSqliteCopy(cookiesDbPath, (db) => {
      let dbVersion = 0;
      try {
        const metaRow = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as
          | { value?: string | number | bigint }
          | undefined;
        if (metaRow && metaRow.value !== undefined) {
          dbVersion = Number(metaRow.value) || 0;
        }
      } catch {
        dbVersion = 0;
      }

      const stripHostHashPrefix = dbVersion >= CHROME_V24_HOST_HASH_VERSION;
      const rows = db
        .prepare(
          `SELECT host_key, name, value, encrypted_value, path, expires_utc,
                  is_secure, is_httponly, samesite, has_expires
           FROM cookies WHERE top_frame_site_key = ''`,
        )
        .all() as unknown as ChromeCookieRow[];

      const now = Date.now();
      const cookies: CookieImportRecord[] = [];

      for (const row of rows) {
        const rawHostKey = String(row.host_key || "");
        if (!rawHostKey || !row.name) continue;

        const hostOnly = !rawHostKey.startsWith(".");
        const domain = rawHostKey.replace(/^\.+/, "").toLowerCase();
        if (!matchesDomainFilter(domain, options.domains)) continue;

        const hasExpires =
          row.has_expires === undefined ? Boolean(row.expires_utc) : Boolean(Number(row.has_expires));
        const expiresAt = hasExpires ? chromeEpochToUnixMs(row.expires_utc) : null;
        if (expiresAt !== null && expiresAt <= now) continue;

        let cookieValue = "";
        if (row.encrypted_value && row.encrypted_value.length > 0) {
          try {
            cookieValue = decryptChromeValue(row.encrypted_value, derivedKey, {
              stripHostHashPrefix,
              hostKey: rawHostKey,
            });
          } catch {
            // Skip individual corrupt/v20 rows rather than aborting entire import
            continue;
          }
        } else if (typeof row.value === "string") {
          cookieValue = row.value;
        }

        cookies.push({
          name: String(row.name),
          value: cookieValue,
          domain,
          hostOnly,
          path: row.path ? String(row.path) : "/",
          expiresAt,
          secure: Boolean(Number(row.is_secure)),
          httpOnly: Boolean(Number(row.is_httponly)),
          sameSite: mapChromeSameSite(row.samesite),
        });
      }

      return cookies;
    });
  } finally {
    derivedKey.fill(0);
  }
}

interface ChromeLoginRow {
  readonly origin_url: string;
  readonly username_value: string;
  readonly password_value: Uint8Array | null;
  readonly blacklisted_by_user: bigint | number;
}

export function importChromePasswords(options: {
  readonly profileDir: string;
  readonly password: string | Buffer;
  readonly domains?: readonly string[];
}): readonly ImportedChromePassword[] {
  const callerSuppliedKey =
    Buffer.isBuffer(options.password) && options.password.length === MAC_PBKDF2_KEYLEN;
  const derivedKey = callerSuppliedKey
    ? Buffer.from(options.password)
    : deriveMacChromeKey(options.password);
  const loginDataPath = path.join(options.profileDir, "Login Data");

  try {
    return withTempSqliteCopy(loginDataPath, (db) => {
      const rows = db
        .prepare("SELECT origin_url, username_value, password_value, blacklisted_by_user FROM logins")
        .all() as unknown as ChromeLoginRow[];

      const credentials: ImportedChromePassword[] = [];
      for (const row of rows) {
        if (Number(row.blacklisted_by_user)) continue;
        const rawOrigin = String(row.origin_url || "").trim();
        if (!rawOrigin) continue;

        let origin = rawOrigin;
        let hostname = "";
        try {
          const parsed = new URL(rawOrigin);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
          origin = parsed.origin;
          hostname = parsed.hostname.toLowerCase();
        } catch {
          continue;
        }

        if (!hostname || !matchesDomainFilter(hostname, options.domains)) continue;

        let decryptedPassword = "";
        if (row.password_value && row.password_value.length > 0) {
          try {
            decryptedPassword = decryptChromeValue(row.password_value, derivedKey, {
              stripHostHashPrefix: false,
            });
          } catch {
            // Skip individual corrupt/v20 rows rather than aborting entire import
            continue;
          }
        }

        credentials.push({
          origin,
          hostname,
          username: String(row.username_value || ""),
          password: decryptedPassword,
        });
      }

      return credentials;
    });
  } finally {
    derivedKey.fill(0);
  }
}

function normalizeSiteDomain(rawHost: string): string | null {
  const cleaned = rawHost.trim().replace(/^\.+/, "").toLowerCase();
  if (!cleaned) return null;
  const registrable = getDomain(cleaned, { allowPrivateDomains: true });
  return registrable ?? cleaned;
}

export function listChromeSites(profileDir: string): readonly ChromeSiteSummary[] {
  const sites = new Map<
    string,
    { cookieCount: number; loginCount: number; usernames: Set<string> }
  >();

  const getOrCreate = (domain: string) => {
    let entry = sites.get(domain);
    if (!entry) {
      entry = { cookieCount: 0, loginCount: 0, usernames: new Set<string>() };
      sites.set(domain, entry);
    }
    return entry;
  };

  const firefoxCookiesPath = path.join(profileDir, "cookies.sqlite");
  if (fs.existsSync(firefoxCookiesPath) && !fs.existsSync(path.join(profileDir, "Cookies"))) {
    try {
      withTempSqliteCopy(firefoxCookiesPath, (db) => {
        const rows = db
          .prepare("SELECT host, COUNT(*) AS cnt FROM moz_cookies GROUP BY host")
          .all() as Array<{ host: string; cnt: number }>;
        for (const row of rows) {
          const domain = normalizeSiteDomain(String(row.host || ""));
          if (!domain) continue;
          getOrCreate(domain).cookieCount += Number(row.cnt || 0);
        }
      });
    } catch {
      // Ignore unreadable Firefox cookies DB when previewing sites.
    }
  }

  const cookiesDbPath = path.join(profileDir, "Cookies");
  if (fs.existsSync(cookiesDbPath)) {
    try {
      withTempSqliteCopy(cookiesDbPath, (db) => {
        const rows = db
          .prepare("SELECT host_key, COUNT(*) AS cnt FROM cookies GROUP BY host_key")
          .all() as Array<{ host_key: string; cnt: number }>;
        for (const row of rows) {
          const domain = normalizeSiteDomain(String(row.host_key || ""));
          if (!domain) continue;
          getOrCreate(domain).cookieCount += Number(row.cnt || 0);
        }
      });
    } catch {
      // Ignore unreadable cookies DB when previewing sites.
    }
  }

  const loginDbPath = path.join(profileDir, "Login Data");
  if (fs.existsSync(loginDbPath)) {
    try {
      withTempSqliteCopy(loginDbPath, (db) => {
        const rows = db
          .prepare(
            "SELECT origin_url, signon_realm, username_value FROM logins WHERE blacklisted_by_user = 0",
          )
          .all() as Array<{
          origin_url?: string;
          signon_realm?: string;
          username_value?: string;
        }>;
        for (const row of rows) {
          const rawUrl = String(row.origin_url || row.signon_realm || "").trim();
          if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) continue;
          let hostname: string;
          try {
            hostname = new URL(rawUrl).hostname;
          } catch {
            continue;
          }
          const domain = normalizeSiteDomain(hostname);
          if (!domain) continue;
          const entry = getOrCreate(domain);
          entry.loginCount += 1;
          const username = String(row.username_value || "").trim();
          if (username) entry.usernames.add(username);
        }
      });
    } catch {
      // Ignore unreadable login DB when previewing sites.
    }
  }

  return Array.from(sites.entries())
    .map(([domain, info]) => ({
      domain,
      cookieCount: info.cookieCount,
      loginCount: info.loginCount,
      usernames: Array.from(info.usernames).slice(0, 3),
    }))
    .sort((a, b) => {
      const aHasLogin = a.loginCount > 0 ? 1 : 0;
      const bHasLogin = b.loginCount > 0 ? 1 : 0;
      if (bHasLogin !== aHasLogin) return bHasLogin - aHasLogin;
      const scoreDiff = b.cookieCount + b.loginCount * 5 - (a.cookieCount + a.loginCount * 5);
      if (scoreDiff !== 0) return scoreDiff;
      return a.domain.localeCompare(b.domain);
    });
}

export function importFirefoxCookies(options: {
  readonly profileDir: string;
  readonly domains?: readonly string[];
}): readonly CookieImportRecord[] {
  const dbPath = path.join(options.profileDir, "cookies.sqlite");
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Firefox Cookies DB not found: ${dbPath}`);
  }

  return withTempSqliteCopy(dbPath, (db) => {
    const rows = db
      .prepare(
        `SELECT host, name, value, path, expiry, isSecure, isHttpOnly, sameSite
         FROM moz_cookies WHERE originAttributes = ''`,
      )
      .all() as Array<{
      host: string;
      name: string;
      value: string;
      path: string;
      expiry: number | bigint | null;
      isSecure: number;
      isHttpOnly: number;
      sameSite: number;
    }>;

    const nowMs = Date.now();
    const records: CookieImportRecord[] = [];

    for (const row of rows) {
      const host = String(row.host || "");
      const name = String(row.name || "");
      if (!host || !name) continue;
      if (!matchesDomainFilter(host, options.domains)) continue;

      const expirySec = row.expiry === null || row.expiry === undefined ? 0 : Number(row.expiry);
      const expiresAt = expirySec > 0 ? expirySec * 1000 : null;
      if (expiresAt !== null && expiresAt <= nowMs) continue;

      const hostOnly = !host.startsWith(".");
      const domain = host.replace(/^\.+/, "").toLowerCase();
      if (!domain) continue;

      records.push({
        domain,
        hostOnly,
        path: String(row.path || "/"),
        name,
        value: String(row.value || ""),
        secure: Boolean(row.isSecure),
        httpOnly: Boolean(row.isHttpOnly),
        sameSite: mapChromeSameSite(row.sameSite),
        expiresAt,
      });
    }

    return records;
  });
}

/**
 * Interactive user-authorized runtime helper ONLY.
 * Never call in automated tests.
 */
export async function getMacChromeKeychainPassword(
  browser: "chrome" | "edge" = "chrome",
): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error(`getMacChromeKeychainPassword() is only supported on macOS (current: ${process.platform})`);
  }
  const service = browser === "edge" ? "Microsoft Edge Safe Storage" : "Chrome Safe Storage";
  const account = browser === "edge" ? "Microsoft Edge" : "Chrome";
  const { stdout } = await execFileAsync(
    "security",
    ["find-generic-password", "-w", "-s", service, "-a", account],
    { encoding: "utf8" },
  );
  return stdout.trim();
}
