import { createHash, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { inject } from "@harness/di";
import type { GatewayPeer } from "@harness/gateway";
import { SqliteService, type SqliteMutation } from "@harness/sqlite";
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

export class HttpSessionService {
  private readonly sqlite = inject(SqliteService);
  private readonly credential: Readonly<Ref<string>>;
  private initializing?: Promise<void>;
  private fingerprint?: ComputedRef<string>;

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
    const now = Date.now();
    const expiresAt = now + lifetimeMs;
    const surfaceId = randomUUID();
    this.sqlite.write(() => [
      ...this.updateCredential(fingerprint),
      [
        "INSERT INTO http_sessions (digest, origin, surface_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        digest(id), origin, surfaceId, now, expiresAt,
      ],
    ]);
    await this.sqlite.flush();
    return { id, expiresAt };
  }

  async verify(id: string, origin: string): Promise<GatewayPeer | null> {
    if (!/^[\w-]{43}$/.test(id)) return null;
    await this.sqlite.flush();
    // Admission must observe logout and token rotation from other processes using this DB.
    const session = this.sqlite.read<{ surface_id: string }>(`
      SELECT surface_id FROM http_sessions
      WHERE digest = ? AND origin = ? AND expires_at > ?
        AND EXISTS (SELECT 1 FROM http_session_credentials WHERE id = 1 AND fingerprint = ?)
    `, digest(id), origin, Date.now(), this.currentFingerprint())[0];
    return session ? { surfaceId: session.surface_id, role: "owner" } : null;
  }

  async revoke(id: string, origin: string): Promise<void> {
    this.currentFingerprint();
    this.sqlite.write(() => [["DELETE FROM http_sessions WHERE digest = ? AND origin = ?", digest(id), origin]]);
    await this.sqlite.flush();
  }

  private async restore(): Promise<void> {
    this.sqlite.createTable("http_session_credentials", `
      id INTEGER PRIMARY KEY CHECK (id = 1),
      salt TEXT NOT NULL,
      fingerprint TEXT NOT NULL
    `);
    this.sqlite.createTable("http_sessions", `
      digest TEXT PRIMARY KEY,
      origin TEXT NOT NULL,
      surface_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    `);
    this.sqlite.write(() => [[
      "INSERT OR IGNORE INTO http_session_credentials (id, salt, fingerprint) VALUES (1, ?, '')",
      randomBytes(32).toString("hex"),
    ]]);
    await this.sqlite.flush();
    const row = this.sqlite.read<{ salt: string }>("SELECT salt FROM http_session_credentials WHERE id = 1")[0];
    if (!row) throw new Error("Session credentials are not initialized");
    this.fingerprint = computed(() => scryptSync(JSON.stringify(this.credential.value), row.salt, 32).toString("hex"));
    this.sqlite.write(() => [
      ...this.updateCredential(this.currentFingerprint()),
      ["DELETE FROM http_sessions WHERE expires_at <= ?", Date.now()],
    ]);
    await this.sqlite.flush();
  }

  private currentFingerprint(): string {
    if (!this.fingerprint) throw new Error("HTTP sessions are not initialized");
    return this.fingerprint.value;
  }

  private updateCredential(fingerprint: string): readonly SqliteMutation[] {
    return [
      ["DELETE FROM http_sessions WHERE EXISTS (SELECT 1 FROM http_session_credentials WHERE id = 1 AND fingerprint <> ?)", fingerprint],
      ["UPDATE http_session_credentials SET fingerprint = ? WHERE id = 1", fingerprint],
    ];
  }
}
