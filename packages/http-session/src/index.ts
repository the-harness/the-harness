import { createHash, randomBytes, randomUUID, scrypt, scryptSync } from "node:crypto";
import { promisify } from "node:util";
import { inject } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import {
  computed,
  effectScope,
  onScopeDispose,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from "reactivity";
import { httpSessionCredentialsTable, httpSessionsTable } from "./schema.ts";

const scryptAsync = promisify(scrypt);
const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface HttpSessionServiceOptions {
  readonly credential: Readonly<Ref<string>>;
}

export interface HttpSession {
  readonly id: string;
  readonly expiresAt: number;
}

export interface VerifiedHttpSession {
  readonly surfaceId: string;
  readonly active: Readonly<Ref<boolean>>;
}

function digest(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

interface CachedHttpSession {
  readonly origin: string;
  readonly scope: string;
  readonly surfaceId: string;
  readonly expiresAt: number;
  readonly active: ShallowRef<boolean>;
}

export class HttpSessionService {
  private readonly sqlite = inject(SqliteService);
  private readonly credential: Readonly<Ref<string>>;
  private readonly sessions = new Map<string, CachedHttpSession>();
  private readonly pendingRevokedScopes = new Set<string>();
  private readonly watchScope = effectScope();
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private initializing?: Promise<void>;
  private tableReady = false;
  private fingerprint?: ComputedRef<string>;
  private lastFingerprint?: string;

  constructor(options: HttpSessionServiceOptions) {
    this.credential = options.credential;
    onScopeDispose(() => {
      this.disposed = true;
      this.watchScope.stop();
      clearTimeout(this.expiryTimer);
      this.expiryTimer = undefined;
    });
  }

  initialize(): Promise<void> {
    return (this.initializing ??= this.restore());
  }

  get credentialId(): string {
    return digest(this.currentFingerprint());
  }

  async create(origin: string, scope = ""): Promise<HttpSession> {
    const fingerprint = this.currentFingerprint();
    const id = randomBytes(32).toString("base64url");
    const sessionDigest = digest(id);
    const now = Date.now();
    const expiresAt = now + lifetimeMs;
    const surfaceId = randomUUID();
    this.syncCredential(fingerprint);
    this.sessions.set(sessionDigest, {
      origin,
      scope,
      surfaceId,
      expiresAt,
      active: shallowRef(true),
    });
    this.sqlite.write(
      "INSERT INTO http_sessions (digest, origin, scope, surface_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      sessionDigest,
      origin,
      scope,
      surfaceId,
      now,
      expiresAt,
    );
    this.scheduleNextExpiry();
    return { id, expiresAt };
  }

  async verify(id: string, origin: string, scope = ""): Promise<VerifiedHttpSession | null> {
    if (!/^[\w-]{43}$/.test(id)) return null;
    this.syncCredential(this.currentFingerprint());
    const sessionDigest = digest(id);
    const session = this.sessions.get(sessionDigest);
    if (!session || session.origin !== origin || session.scope !== scope) return null;
    if (session.expiresAt <= Date.now()) {
      this.deleteSession(sessionDigest, session);
      this.sqlite.write("DELETE FROM http_sessions WHERE digest = ?", sessionDigest);
      this.scheduleNextExpiry();
      return null;
    }
    return {
      surfaceId: session.surfaceId,
      active: session.active,
    };
  }

  async revoke(id: string, origin: string, scope = ""): Promise<void> {
    this.syncCredential(this.currentFingerprint());
    const sessionDigest = digest(id);
    const existing = this.sessions.get(sessionDigest);
    if (existing && existing.origin === origin && existing.scope === scope) {
      this.deleteSession(sessionDigest, existing);
    }
    this.sqlite.write(
      "DELETE FROM http_sessions WHERE digest = ? AND origin = ? AND scope = ?",
      sessionDigest,
      origin,
      scope,
    );
    this.scheduleNextExpiry();
  }

  revokeScope(scope: string): void {
    for (const [sessionDigest, entry] of this.sessions) {
      if (entry.scope === scope) {
        this.deleteSession(sessionDigest, entry);
      }
    }
    if (this.tableReady) {
      this.sqlite.write("DELETE FROM http_sessions WHERE scope = ?", scope);
    } else {
      this.pendingRevokedScopes.add(scope);
    }
    this.scheduleNextExpiry();
  }

  private deleteSession(sessionDigest: string, entry: CachedHttpSession): void {
    this.sessions.delete(sessionDigest);
    entry.active.value = false;
  }

  private async restore(): Promise<void> {
    await this.sqlite.ensureTable(httpSessionCredentialsTable);
    await this.sqlite.ensureTable(httpSessionsTable);
    this.tableReady = true;
    for (const revokedScope of this.pendingRevokedScopes) {
      this.sqlite.write("DELETE FROM http_sessions WHERE scope = ?", revokedScope);
    }
    this.pendingRevokedScopes.clear();
    this.sqlite.write(
      "INSERT OR IGNORE INTO http_session_credentials (id, salt, fingerprint) VALUES (1, ?, '')",
      randomBytes(32).toString("hex"),
    );
    const row = (
      await this.sqlite.read<{ salt: string; fingerprint: string }>(
        "SELECT salt, fingerprint FROM http_session_credentials WHERE id = 1",
      )
    )[0];
    if (!row) throw new Error("Session credentials are not initialized");
    const initialCredential = this.credential.value;
    const initialFingerprint = (
      (await scryptAsync(JSON.stringify(initialCredential), row.salt, 32)) as Buffer
    ).toString("hex");
    if (this.disposed) return;
    const fp = this.watchScope.run(() =>
      computed(() => {
        const current = this.credential.value;
        if (current === initialCredential) return initialFingerprint;
        return scryptSync(JSON.stringify(current), row.salt, 32).toString("hex");
      }),
    );
    if (!fp) return;
    this.fingerprint = fp;
    const now = Date.now();
    const fingerprint = this.currentFingerprint();
    this.lastFingerprint = row.fingerprint;
    const ownerMatches = row.fingerprint === fingerprint;
    if (!ownerMatches) {
      this.syncCredential(fingerprint);
    }
    const rows = await this.sqlite.read<{
      digest: string;
      origin: string;
      scope: string;
      surface_id: string;
      expires_at: number;
    }>(
      ownerMatches
        ? "SELECT digest, origin, scope, surface_id, expires_at FROM http_sessions WHERE expires_at > ?"
        : "SELECT digest, origin, scope, surface_id, expires_at FROM http_sessions WHERE scope <> '' AND expires_at > ?",
      now,
    );
    if (this.disposed) return;
    for (const session of rows) {
      if (!this.sessions.has(session.digest)) {
        this.sessions.set(session.digest, {
          origin: session.origin,
          scope: session.scope,
          surfaceId: session.surface_id,
          expiresAt: session.expires_at,
          active: shallowRef(true),
        });
      }
    }
    this.sqlite.write("DELETE FROM http_sessions WHERE expires_at <= ?", now);
    this.syncCredential(this.currentFingerprint());
    this.watchScope.run(() => {
      watch(fp, (next) => this.syncCredential(next), { flush: "sync" });
    });
    this.expireDueSessions();
    this.scheduleNextExpiry();
  }

  private currentFingerprint(): string {
    if (!this.fingerprint) throw new Error("HTTP sessions are not initialized");
    return this.fingerprint.value;
  }

  private syncCredential(fingerprint: string): void {
    if (this.lastFingerprint === fingerprint) return;
    this.lastFingerprint = fingerprint;
    for (const [sessionDigest, entry] of this.sessions) {
      if (entry.scope === "") {
        this.deleteSession(sessionDigest, entry);
      }
    }
    this.sqlite.write(
      "DELETE FROM http_sessions WHERE scope = '' AND EXISTS (SELECT 1 FROM http_session_credentials WHERE id = 1 AND fingerprint <> ?)",
      fingerprint,
    );
    this.sqlite.write(
      "UPDATE http_session_credentials SET fingerprint = ? WHERE id = 1",
      fingerprint,
    );
    this.scheduleNextExpiry();
  }

  private expireDueSessions(now = Date.now()): void {
    let expired = false;
    for (const [sessionDigest, entry] of this.sessions) {
      if (entry.expiresAt <= now) {
        this.deleteSession(sessionDigest, entry);
        expired = true;
      }
    }
    if (expired && this.tableReady) {
      this.sqlite.write("DELETE FROM http_sessions WHERE expires_at <= ?", now);
    }
  }

  private scheduleNextExpiry(): void {
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    if (this.disposed) return;
    let nextExpiry: number | undefined;
    for (const entry of this.sessions.values()) {
      if (nextExpiry === undefined || entry.expiresAt < nextExpiry) {
        nextExpiry = entry.expiresAt;
      }
    }
    if (nextExpiry === undefined) return;
    const timer = setTimeout(
      () => {
        this.expiryTimer = undefined;
        if (this.disposed) return;
        this.expireDueSessions();
        this.scheduleNextExpiry();
      },
      Math.min(Math.max(1, nextExpiry - Date.now()), MAX_TIMEOUT_MS),
    );
    timer.unref?.();
    this.expiryTimer = timer;
  }
}
