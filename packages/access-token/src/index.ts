import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  AccessAuthority,
  AccessGrant,
  nextAccessExpiry,
  OwnerAccessPrincipal,
} from "@harness/access";
import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import type { SerializedVariant } from "@harness/variants";
import {
  onScopeDispose,
  shallowReactive,
  shallowRef,
  type ShallowReactive,
  type ShallowRef,
} from "reactivity";
import { accessTokensTable, scopedAccessTokensTable } from "./schema.ts";
import {
  AccessTokenPrincipal,
  type AccessTokenId,
  type AccessTokenSummary,
  type CreateAccessTokenInput,
  type CreatedAccessToken,
} from "./types.ts";

export * from "./types.ts";

const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const TOKEN_PATTERN = /^htk_([A-Za-z0-9]{12})_([A-Za-z0-9_-]{43})$/;
const LAST_USED_WRITE_INTERVAL_MS = 30_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

interface StoredAccessTokenRow {
  readonly id: string;
  readonly name: string;
  readonly token_prefix: string;
  readonly secret_sha256: string;
  readonly grants_json: string;
  readonly created_at: number;
  readonly last_used_at: number | null;
}

interface StoredAccessTokenEntry {
  readonly summary: AccessTokenSummary;
  readonly secretSha256: Buffer;
  readonly authority: AccessAuthority;
}

function generateAccessTokenId(): AccessTokenId {
  let out = "";
  for (let i = 0; i < 12; i++) {
    out += ID_ALPHABET[randomInt(0, ID_ALPHABET.length)]!;
  }
  return out as AccessTokenId;
}

export class AccessTokenService {
  readonly configuredToken: string | undefined;
  private readonly sqlite = inject(SqliteService);
  private readonly persistedToken: ShallowRef<string | undefined> = shallowRef();
  private readonly tokensMap: ShallowReactive<Map<AccessTokenId, AccessTokenSummary>> =
    shallowReactive(new Map<AccessTokenId, AccessTokenSummary>());
  readonly tokens: ShallowReactive<ReadonlyMap<AccessTokenId, AccessTokenSummary>> =
    this.tokensMap;
  private readonly records = new Map<AccessTokenId, StoredAccessTokenEntry>();
  private readonly expiryEpoch: ShallowRef<number> = shallowRef(0);
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private initializing: Promise<void> | undefined;

  constructor(token?: string) {
    this.configuredToken = token || undefined;
    onScopeDispose(() => {
      this.disposed = true;
      this.clearExpiryTimer();
    });
    onServiceInit(() => this.initialize());
  }

  get token(): string {
    const persisted = this.persistedToken.value;
    if (!persisted) throw new Error("Access token is not initialized");
    return this.configuredToken ?? persisted;
  }

  initialize(): Promise<void> {
    return (this.initializing ??= this.restore());
  }

  async refresh(): Promise<void> {
    await this.initialize();
    await this.readCommittedToken();
  }

  verify(candidate: string): (() => AccessAuthority | null) | null {
    const current = this.token;
    const trimmed = candidate.trim();
    if (!trimmed) return null;

    if (!trimmed.startsWith("htk_")) {
      const matched = timingSafeEqual(
        createHash("sha256").update(trimmed).digest(),
        createHash("sha256").update(current).digest(),
      );
      if (!matched) return null;
      const ownerAuthority = AccessAuthority.full(OwnerAccessPrincipal.create());
      return () => (this.token === current ? ownerAuthority : null);
    }

    const match = TOKEN_PATTERN.exec(trimmed);
    if (!match) return null;
    const id = match[1]! as AccessTokenId;
    const secret = match[2]!;
    const entry = this.records.get(id);
    if (!entry) return null;

    const candidateSha256 = createHash("sha256").update(secret).digest();
    if (
      candidateSha256.length !== entry.secretSha256.length ||
      !timingSafeEqual(candidateSha256, entry.secretSha256)
    ) {
      return null;
    }
    if (entry.authority.active() === null) return null;

    const now = Date.now();
    if (
      entry.summary.lastUsedAt === undefined ||
      now - entry.summary.lastUsedAt >= LAST_USED_WRITE_INTERVAL_MS
    ) {
      const updatedSummary: AccessTokenSummary = { ...entry.summary, lastUsedAt: now };
      this.sqlite.write(
        "UPDATE scoped_access_tokens SET last_used_at = ? WHERE id = ?",
        now,
        id,
      );
      this.records.set(id, { ...entry, summary: updatedSummary });
      this.tokensMap.set(id, updatedSummary);
    }

    return () => {
      void this.expiryEpoch.value;
      if (!this.tokensMap.has(id)) return null;
      return this.records.get(id)?.authority.active() ?? null;
    };
  }

  async reset(): Promise<void> {
    if (this.configuredToken) {
      throw new Error("Change or unset HARNESS_TOKEN to reset a configured token");
    }
    if (!this.persistedToken.value) throw new Error("Access token is not initialized");
    const token = randomBytes(32).toString("base64url");
    this.sqlite.write("UPDATE access_tokens SET token = ? WHERE id = 1", token);
    this.persistedToken.value = token;
  }

  create(input: CreateAccessTokenInput): CreatedAccessToken {
    const name = input.name.trim();
    if (!name) throw new Error("Access token name must not be empty");
    if (input.grants.length === 0) throw new Error("Access token must include at least one grant");
    const createdAt = Date.now();

    let id = generateAccessTokenId();
    while (this.records.has(id)) id = generateAccessTokenId();
    const grants = [...input.grants];
    const authority = AccessAuthority.create({
      principal: AccessTokenPrincipal.create({ tokenId: id, name }),
      grants,
    });
    if (authority.active() === null) {
      throw new Error("Access token grants must include at least one active grant");
    }

    const secret = randomBytes(32).toString("base64url");
    const tokenPrefix = `htk_${id}`;
    const token = `${tokenPrefix}_${secret}`;
    const secretSha256 = createHash("sha256").update(secret).digest();
    const grantsJson = JSON.stringify(grants.map((grant) => AccessGrant.serialize(grant)));

    this.sqlite.write(
      "INSERT INTO scoped_access_tokens (id, name, token_prefix, secret_sha256, grants_json, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)",
      id,
      name,
      tokenPrefix,
      secretSha256.toString("hex"),
      grantsJson,
      createdAt,
    );

    const summary: AccessTokenSummary = { id, name, tokenPrefix, grants, createdAt };
    this.records.set(id, { summary, secretSha256, authority });
    this.tokensMap.set(id, summary);
    this.scheduleNextExpiry();
    return { summary, token };
  }

  revoke(id: AccessTokenId): boolean {
    if (!this.records.has(id)) return false;
    this.sqlite.write("DELETE FROM scoped_access_tokens WHERE id = ?", id);
    this.records.delete(id);
    this.tokensMap.delete(id);
    this.scheduleNextExpiry();
    return true;
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer !== undefined) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = undefined;
    }
  }

  private scheduleNextExpiry(): void {
    this.clearExpiryTimer();
    if (this.disposed) return;
    const nextExpiry = nextAccessExpiry(
      Array.from(this.records.values(), (entry) => entry.summary.grants),
    );
    if (nextExpiry === undefined) return;
    const now = Date.now();
    const timer = setTimeout(
      () => {
        this.expiryTimer = undefined;
        if (this.disposed) return;
        this.expiryEpoch.value += 1;
        this.scheduleNextExpiry();
      },
      Math.min(Math.max(1, nextExpiry - now), MAX_TIMEOUT_MS),
    );
    timer.unref?.();
    this.expiryTimer = timer;
  }

  private async restore(): Promise<void> {
    await Promise.all([
      this.sqlite.ensureTable(accessTokensTable),
      this.sqlite.ensureTable(scopedAccessTokensTable),
    ]);
    this.sqlite.write(
      "INSERT OR IGNORE INTO access_tokens (id, token) VALUES (1, ?)",
      randomBytes(32).toString("base64url"),
    );
    const [, rows] = await Promise.all([
      this.readCommittedToken(),
      this.sqlite.read<StoredAccessTokenRow>(
        "SELECT id, name, token_prefix, secret_sha256, grants_json, created_at, last_used_at FROM scoped_access_tokens ORDER BY created_at ASC, rowid ASC",
      ),
    ]);
    if (this.disposed) return;
    for (const row of rows) {
      const id = row.id as AccessTokenId;
      if (this.records.has(id)) continue;
      const grants = (JSON.parse(row.grants_json) as SerializedVariant[]).map((item) =>
        AccessGrant.deserialize(item),
      );
      const summary: AccessTokenSummary = {
        id,
        name: row.name,
        tokenPrefix: row.token_prefix,
        grants,
        createdAt: row.created_at,
        ...(row.last_used_at !== null ? { lastUsedAt: row.last_used_at } : {}),
      };
      const authority = AccessAuthority.create({
        principal: AccessTokenPrincipal.create({ tokenId: id, name: row.name }),
        grants,
      });
      this.records.set(id, {
        summary,
        secretSha256: Buffer.from(row.secret_sha256, "hex"),
        authority,
      });
      this.tokensMap.set(id, summary);
    }
    this.scheduleNextExpiry();
  }

  private async readCommittedToken(): Promise<void> {
    const row = (
      await this.sqlite.read<{ token: string }>(
        "SELECT token FROM access_tokens WHERE id = 1",
      )
    )[0];
    if (!row || !/^[\w-]{43}$/.test(row.token)) throw new Error("Invalid persisted access token");
    this.persistedToken.value = row.token;
  }
}
