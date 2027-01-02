import crypto from "node:crypto";
import { BrowserCookieService } from "@harness/browser-cookie";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { SecretStorageService } from "@harness/secret-storage";
import { SqliteService } from "@harness/sqlite";
import {
  deriveMacChromeKey,
  detectBrowserKindForProfile,
  getMacChromeKeychainPassword,
  importChromeCookies,
  importChromePasswords,
  importFirefoxCookies,
  listChromeProfiles as discoverChromeProfiles,
  listChromeSites as discoverChromeSites,
  sweepStaleTempCopies,
} from "./chrome-importer.ts";
import type {
  BrowserKind,
  ChromeImportOptions,
  ChromeImportResult,
  ChromeProfileInfo,
  ChromeSiteSummary,
  CredentialSecret,
  CredentialSummary,
  SaveCredentialInput,
} from "./contract.ts";
import { decryptSecret, encryptSecret, loadOrCreateDek } from "./crypto.ts";
import { browserCredentialsTable } from "./schema.ts";

export type {
  BrowserKind,
  ChromeImportOptions,
  ChromeImportResult,
  ChromeProfileInfo,
  ChromeSiteSummary,
  CredentialSecret,
  CredentialSummary,
  DetectedLoginForm,
  SaveCredentialInput,
} from "./contract.ts";

const SECRET_EXTENSION_ID = "@harness/browser-auth";
const SECRET_DEK_KEY = "credential-dek";

function parseOriginAndHost(
  input: string,
): { readonly origin: string; readonly hostname: string } | null {
  const raw = input.trim();
  if (!raw) return null;
  try {
    const parsed = raw.includes("://") ? new URL(raw) : new URL(`https://${raw}`);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname) return null;
    return { origin: parsed.origin.toLowerCase(), hostname };
  } catch {
    return null;
  }
}

interface StoredCredential {
  readonly id: string;
  readonly origin: string;
  readonly hostname: string;
  readonly username: string;
  readonly password: string;
  readonly updatedAt: number;
}

interface CredentialRow {
  readonly id: string;
  readonly origin: string;
  readonly hostname: string;
  readonly username: string;
  readonly password_enc: string;
  readonly updated_at: number;
}

function makeCredentialId(origin: string, username: string): string {
  return crypto
    .createHash("sha256")
    .update(`${origin.toLowerCase()}\0${username}`)
    .digest("hex")
    .slice(0, 16);
}

export class BrowserAuthService {
  private readonly sqlite: SqliteService;
  private readonly secretStorage: SecretStorageService | undefined;
  private readonly cookieService: BrowserCookieService;
  private readonly credentials = new Map<string, StoredCredential>();
  private dek: Buffer | null = null;

  constructor() {
    this.sqlite = inject(SqliteService);
    this.secretStorage = optionalInject(SecretStorageService);
    this.cookieService = inject(BrowserCookieService);

    onServiceInit(async () => {
      await this.sqlite.ensureTable(browserCredentialsTable);
      this.dek = loadOrCreateDek(this.secretStorage, SECRET_EXTENSION_ID, SECRET_DEK_KEY);
      sweepStaleTempCopies();

      const rows = await this.sqlite.read<CredentialRow>(
        "SELECT id, origin, hostname, username, password_enc, updated_at FROM browser_credentials",
      );

      for (const row of rows) {
        try {
          const password = decryptSecret(row.password_enc, this.dek);
          this.credentials.set(row.id, {
            id: row.id,
            origin: row.origin,
            hostname: row.hostname.toLowerCase(),
            username: row.username,
            password,
            updatedAt: row.updated_at,
          });
        } catch {
          // Skip rows that cannot be decrypted with current DEK
        }
      }
    });
  }

  private requireDek(): Buffer {
    if (!this.dek) {
      throw new Error("BrowserAuthService not initialized; await scope.ready() before use");
    }
    return this.dek;
  }

  private persistUpsert(record: StoredCredential): void {
    const passwordEnc = encryptSecret(record.password, this.requireDek());
    this.sqlite.write(
      `INSERT INTO browser_credentials (id, origin, hostname, username, password_enc, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         origin = excluded.origin,
         hostname = excluded.hostname,
         username = excluded.username,
         password_enc = excluded.password_enc,
         updated_at = excluded.updated_at`,
      record.id,
      record.origin,
      record.hostname,
      record.username,
      passwordEnc,
      record.updatedAt,
    );
  }

  listChromeProfiles(baseDir?: string): readonly ChromeProfileInfo[] {
    return discoverChromeProfiles(baseDir);
  }

  listChromeSites(profileDir: string): readonly ChromeSiteSummary[] {
    return discoverChromeSites(profileDir);
  }

  async importFromChrome(options: ChromeImportOptions): Promise<ChromeImportResult> {
    const wantCookies = options.importCookies ?? true;
    const wantPasswords = options.importPasswords ?? true;
    const browserKind = detectBrowserKindForProfile(options.profileDir);

    if (browserKind === "firefox") {
      let cookiesImported = 0;
      if (wantCookies) {
        const importedCookies = importFirefoxCookies({
          profileDir: options.profileDir,
          domains: options.domains,
        });
        cookiesImported = this.cookieService.import(importedCookies);
      }
      return { cookiesImported, passwordsImported: 0 };
    }

    const rawPassword =
      options.password && options.password.length > 0
        ? options.password
        : await getMacChromeKeychainPassword(browserKind);

    const derivedKey = deriveMacChromeKey(rawPassword);
    try {
      let cookiesImported = 0;
      let passwordsImported = 0;

      if (wantCookies) {
        const importedCookies = importChromeCookies({
          profileDir: options.profileDir,
          password: derivedKey,
          domains: options.domains,
        });
        cookiesImported = this.cookieService.import(importedCookies);
      }

      if (wantPasswords) {
        const importedPasswords = importChromePasswords({
          profileDir: options.profileDir,
          password: derivedKey,
          domains: options.domains,
        });
        for (const entry of importedPasswords) {
          this.saveCredential({
            origin: entry.origin,
            username: entry.username,
            password: entry.password,
          });
          passwordsImported++;
        }
      }

      return { cookiesImported, passwordsImported };
    } finally {
      derivedKey.fill(0);
    }
  }

  listCredentials(origin?: string): readonly CredentialSummary[] {
    if (origin === undefined) {
      return Array.from(this.credentials.values()).map((rec) => ({
        id: rec.id,
        origin: rec.origin,
        hostname: rec.hostname,
        username: rec.username,
      }));
    }

    const parsed = parseOriginAndHost(origin);
    if (!parsed) return [];
    const targetOrigin = parsed.origin;

    const exact: CredentialSummary[] = [];
    for (const rec of this.credentials.values()) {
      if (rec.origin.toLowerCase() === targetOrigin) {
        exact.push({
          id: rec.id,
          origin: rec.origin,
          hostname: rec.hostname,
          username: rec.username,
        });
      }
    }

    return exact;
  }

  getCredential(id: string, expectedOrigin?: string): CredentialSecret | null {
    const rec = this.credentials.get(id);
    if (!rec) return null;

    if (expectedOrigin !== undefined) {
      const parsed = parseOriginAndHost(expectedOrigin);
      if (!parsed) return null;
      const matched = this.listCredentials(parsed.origin);
      if (!matched.some((m) => m.id === id)) {
        return null;
      }
    }

    return {
      id: rec.id,
      origin: rec.origin,
      hostname: rec.hostname,
      username: rec.username,
      password: rec.password,
    };
  }

  saveCredential(entry: SaveCredentialInput): CredentialSummary {
    const parsed = parseOriginAndHost(entry.origin);
    if (!parsed) {
      throw new Error(`Invalid credential origin: ${entry.origin}`);
    }
    const id = makeCredentialId(parsed.origin, entry.username);
    const record: StoredCredential = {
      id,
      origin: parsed.origin,
      hostname: parsed.hostname,
      username: entry.username,
      password: entry.password,
      updatedAt: Date.now(),
    };
    this.persistUpsert(record);
    this.credentials.set(id, record);
    return {
      id: record.id,
      origin: record.origin,
      hostname: record.hostname,
      username: record.username,
    };
  }

  deleteCredential(id?: string): void {
    if (id === undefined) {
      this.sqlite.write("DELETE FROM browser_credentials");
      this.credentials.clear();
      return;
    }
    if (this.credentials.has(id)) {
      this.sqlite.write("DELETE FROM browser_credentials WHERE id = ?", id);
      this.credentials.delete(id);
    }
  }
}
