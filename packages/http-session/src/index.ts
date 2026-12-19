import { createHash, randomBytes, randomUUID, scrypt, scryptSync } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
import { inject } from "@harness/di";
import type { GatewayPeer } from "@harness/gateway";
import { SqliteService } from "@harness/sqlite";
import { httpSessionCredentialsTable, httpSessionsTable } from "./schema.ts";
import { computed, type ComputedRef, type Ref } from "reactivity";

const lifetimeMs = 30 * 24 * 60 * 60 * 1000;

export interface HttpSessionServiceOptions {
  readonly credential: Readonly<Ref<string>>;
}

export interface HttpSession {
  readonly id: string;
  readonly expiresAt: number;
}

function digest(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

interface CachedHttpSession {
  readonly origin: string;
  readonly surfaceId: string;
  readonly expiresAt: number;
}

export class HttpSessionService {
  private readonly sqlite = inject(SqliteService);
  private readonly credential: Readonly<Ref<string>>;
  private readonly sessions = new Map<string, CachedHttpSession>();
  private initializing?: Promise<void>;
  private fingerprint?: ComputedRef<string>;
  private lastFingerprint?: string;

  constructor(options: HttpSessionServiceOptions) {
    this.credential = options.credential;
  }

  initialize(): Promise<void> {
    return this.initializing ??= this.restore();
  }

  get credentialId(): string {
    return digest(this.currentFingerprint());
  }

  async create(origin: string): Promise<HttpSession> {
    const fingerprint = this.currentFingerprint();
    const id = randomBytes(32).toString("base64url");
    const sessionDigest = digest(id);
    const now = Date.now();
    const expiresAt = now + lifetimeMs;
    const surfaceId = randomUUID();
    this.syncCredential(fingerprint);
    this.sessions.set(sessionDigest, { origin, surfaceId, expiresAt });
    this.sqlite.write(
      "INSERT INTO http_sessions (digest, origin, surface_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      sessionDigest, origin, surfaceId, now, expiresAt,
    );
    return { id, expiresAt };
  }

  async verify(id: string, origin: string): Promise<GatewayPeer | null> {
    if (!/^[\w-]{43}$/.test(id)) return null;
    this.syncCredential(this.currentFingerprint());
    const sessionDigest = digest(id);
    const session = this.sessions.get(sessionDigest);
    if (!session || session.origin !== origin) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(sessionDigest);
      return null;
    }
    return { surfaceId: session.surfaceId, role: "owner" };
  }

  async revoke(id: string, origin: string): Promise<void> {
    this.syncCredential(this.currentFingerprint());
    const sessionDigest = digest(id);
    if (this.sessions.get(sessionDigest)?.origin === origin) {
      this.sessions.delete(sessionDigest);
    }
    this.sqlite.write("DELETE FROM http_sessions WHERE digest = ? AND origin = ?", sessionDigest, origin);
  }

  private async restore(): Promise<void> {
    await this.sqlite.ensureTable(httpSessionCredentialsTable);
    await this.sqlite.ensureTable(httpSessionsTable);
    this.sqlite.write(
      "INSERT OR IGNORE INTO http_session_credentials (id, salt, fingerprint) VALUES (1, ?, '')",
      randomBytes(32).toString("hex"),
    );
    const row = (await this.sqlite.read<{ salt: string; fingerprint: string }>(
      "SELECT salt, fingerprint FROM http_session_credentials WHERE id = 1",
    ))[0];
    if (!row) throw new Error("Session credentials are not initialized");
    const initialCredential = this.credential.value;
    const initialFingerprint = (
      (await scryptAsync(JSON.stringify(initialCredential), row.salt, 32)) as Buffer
    ).toString("hex");
    this.fingerprint = computed(() => {
      const current = this.credential.value;
      if (current === initialCredential) return initialFingerprint;
      return scryptSync(JSON.stringify(current), row.salt, 32).toString("hex");
    });
    const now = Date.now();
    const fingerprint = this.currentFingerprint();
    this.lastFingerprint = row.fingerprint;
    if (row.fingerprint === fingerprint) {
      const rows = await this.sqlite.read<{
        digest: string;
        origin: string;
        surface_id: string;
        expires_at: number;
      }>("SELECT digest, origin, surface_id, expires_at FROM http_sessions WHERE expires_at > ?", now);
      for (const session of rows) {
        this.sessions.set(session.digest, {
          origin: session.origin,
          surfaceId: session.surface_id,
          expiresAt: session.expires_at,
        });
      }
    } else {
      this.syncCredential(fingerprint);
    }
    this.sqlite.write("DELETE FROM http_sessions WHERE expires_at <= ?", now);
  }

  private currentFingerprint(): string {
    if (!this.fingerprint) throw new Error("HTTP sessions are not initialized");
    return this.fingerprint.value;
  }

  private syncCredential(fingerprint: string): void {
    if (this.lastFingerprint === fingerprint) return;
    this.lastFingerprint = fingerprint;
    this.sessions.clear();
    this.sqlite.write(
      "DELETE FROM http_sessions WHERE EXISTS (SELECT 1 FROM http_session_credentials WHERE id = 1 AND fingerprint <> ?)",
      fingerprint,
    );
    this.sqlite.write("UPDATE http_session_credentials SET fingerprint = ? WHERE id = 1", fingerprint);
  }
}
