import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  AccessAuthority,
  AccessDeniedError,
  AccessGrant,
  AllAccessCapabilities,
  nextAccessExpiry,
  type AccessResource,
} from "@harness/access";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { SqliteService } from "@harness/sqlite";
import { ExtensibleVariants, type SerializedVariant } from "@harness/variants";
import {
  onScopeDispose,
  shallowReactive,
  shallowRef,
  type Ref,
  type ShallowReactive,
  type ShallowRef,
} from "reactivity";
import { sharesTable } from "./schema.ts";
import {
  ShareAccessPrincipal,
  type CreatedShare,
  type CreateShareInput,
  type ShareId,
  type ShareRecord,
  type UpdateShareInput,
} from "./types.ts";

const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_PATTERN = /^[A-Za-z0-9]{16}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_TIMEOUT_MS = 2_147_483_647;

interface ShareRow {
  readonly id: string;
  readonly secret_sha256: string;
  readonly label: string | null;
  readonly grants_json: string;
  readonly created_at: number;
}

function generateShareId(): ShareId {
  let out = "";
  for (let i = 0; i < 16; i++) {
    out += ID_ALPHABET[randomInt(0, ID_ALPHABET.length)]!;
  }
  return out as ShareId;
}

function computeActiveAuthority(
  id: ShareId,
  grants: readonly AccessGrant[],
): AccessAuthority | null {
  return AccessAuthority.create({
    principal: ShareAccessPrincipal.create({ shareId: id }),
    grants,
  }).active();
}

function validateShareGrants(id: ShareId, grants: readonly AccessGrant[]): AccessAuthority {
  if (grants.length === 0) {
    throw new Error("Share must include at least one grant");
  }
  for (const grant of grants) {
    if (
      ExtensibleVariants.isFallback(grant) ||
      grant.path.some((segment) => ExtensibleVariants.isFallback(segment)) ||
      (grant.constraints ?? []).some((constraint) => ExtensibleVariants.isFallback(constraint)) ||
      grant.capabilities.some(
        (capability) =>
          ExtensibleVariants.isFallback(capability) || capability instanceof AllAccessCapabilities,
      )
    ) {
      throw new AccessDeniedError("Shares cannot grant AllAccessCapabilities");
    }
  }
  const activeAuthority = computeActiveAuthority(id, grants);
  if (activeAuthority === null) {
    throw new Error("Share grants must include at least one active grant");
  }
  return activeAuthority;
}

export interface ShareServiceHooks {
  readonly revoke: HookSlot<ShareId, void>;
}

export class ShareService {
  private readonly sqlite = inject(SqliteService);
  private readonly sharesMap: ShallowReactive<Map<ShareId, ShareRecord>> = shallowReactive(
    new Map<ShareId, ShareRecord>(),
  );
  private readonly secrets = new Map<ShareId, Buffer>();
  private readonly authorities = new Map<ShareId, ShallowRef<AccessAuthority | null>>();
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  readonly hooks: ShareServiceHooks = {
    revoke: new HookSlot<ShareId, void>(),
  };
  readonly shares: ShallowReactive<ReadonlyMap<ShareId, ShareRecord>> = this.sharesMap;

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      clearTimeout(this.expiryTimer);
      this.expiryTimer = undefined;
    });
    onServiceInit(async () => {
      await this.sqlite.ensureTable(sharesTable);
      const rows = await this.sqlite.read<ShareRow>(
        "SELECT id, secret_sha256, label, grants_json, created_at FROM shares ORDER BY created_at ASC, rowid ASC",
      );
      if (this.disposed) return;
      for (const row of rows) {
        const id = row.id as ShareId;
        if (this.sharesMap.has(id)) continue;
        const grants = (JSON.parse(row.grants_json) as SerializedVariant[]).map((item) =>
          AccessGrant.deserialize(item),
        );
        this.secrets.set(id, Buffer.from(row.secret_sha256, "hex"));
        this.sharesMap.set(id, {
          id,
          ...(row.label !== null ? { label: row.label } : {}),
          grants,
          createdAt: row.created_at,
        });
      }
      this.scheduleNextExpiry();
    });
  }

  create(input: CreateShareInput): CreatedShare {
    let id = generateShareId();
    while (this.sharesMap.has(id)) id = generateShareId();
    const grants = [...input.grants];
    const activeAuthority = validateShareGrants(id, grants);

    const createdAt = Date.now();
    const secret = randomBytes(32).toString("base64url");
    const secretSha256 = createHash("sha256").update(secret).digest();
    const label = input.label?.trim() || undefined;
    const share: ShareRecord = {
      id,
      ...(label ? { label } : {}),
      grants,
      createdAt,
    };

    this.sqlite.write(
      "INSERT INTO shares (id, secret_sha256, label, grants_json, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      secretSha256.toString("hex"),
      share.label ?? null,
      JSON.stringify(share.grants.map((grant) => AccessGrant.serialize(grant))),
      share.createdAt,
    );
    this.secrets.set(id, secretSha256);
    this.sharesMap.set(id, share);
    this.authorities.set(id, shallowRef<AccessAuthority | null>(activeAuthority));
    this.scheduleNextExpiry();
    return { share, secret };
  }

  update(input: UpdateShareInput): ShareRecord | undefined {
    const existing = this.sharesMap.get(input.id);
    if (!existing) return undefined;
    const grants = input.grants ? [...input.grants] : existing.grants;
    const nextAuth =
      input.grants !== undefined
        ? validateShareGrants(existing.id, grants)
        : computeActiveAuthority(existing.id, grants);
    const label = input.label === undefined ? existing.label : input.label.trim() || undefined;
    const next: ShareRecord = {
      id: existing.id,
      ...(label ? { label } : {}),
      grants,
      createdAt: existing.createdAt,
    };

    this.sqlite.write(
      "UPDATE shares SET label = ?, grants_json = ? WHERE id = ?",
      next.label ?? null,
      JSON.stringify(next.grants.map((grant) => AccessGrant.serialize(grant))),
      next.id,
    );
    this.sharesMap.set(next.id, next);
    const authRef = this.authorities.get(next.id);
    if (authRef) {
      if (nextAuth === null) {
        this.authorities.delete(next.id);
      }
      authRef.value = nextAuth;
    } else if (nextAuth !== null) {
      this.authorities.set(next.id, shallowRef<AccessAuthority | null>(nextAuth));
    }
    this.scheduleNextExpiry();
    return next;
  }

  revoke(id: ShareId): boolean {
    if (!this.sharesMap.has(id)) return false;
    this.deleteShare(id);
    this.scheduleNextExpiry();
    return true;
  }

  revokeWhere(predicate: (resource: AccessResource) => boolean): number {
    const matched: ShareId[] = [];
    for (const share of this.sharesMap.values()) {
      if (share.grants.some((grant) => grant.path.some((resource) => predicate(resource)))) {
        matched.push(share.id);
      }
    }
    for (const id of matched) {
      this.deleteShare(id);
    }
    if (matched.length > 0) this.scheduleNextExpiry();
    return matched.length;
  }

  verify(id: ShareId, secret: string): Readonly<Ref<AccessAuthority | null>> | null {
    if (!ID_PATTERN.test(id) || !SECRET_PATTERN.test(secret)) return null;
    const expected = this.secrets.get(id);
    if (!expected) return null;
    const candidate = createHash("sha256").update(secret).digest();
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
      return null;
    }
    return this.authority(id);
  }

  authority(id: ShareId): Readonly<Ref<AccessAuthority | null>> | null {
    if (!ID_PATTERN.test(id)) return null;
    const share = this.sharesMap.get(id);
    const existing = this.authorities.get(id);
    if (!share) {
      if (existing) {
        this.authorities.delete(id);
        existing.value = null;
      }
      return null;
    }
    const next = computeActiveAuthority(id, share.grants);
    if (next === null) {
      if (existing) {
        this.authorities.delete(id);
        existing.value = null;
      }
      return null;
    }
    if (existing) {
      if (existing.value === null || existing.value.grants.length !== next.grants.length) {
        existing.value = next;
      }
      return existing;
    }
    const created = shallowRef<AccessAuthority | null>(next);
    this.authorities.set(id, created);
    return created;
  }

  private deleteShare(id: ShareId): void {
    this.sqlite.write("DELETE FROM shares WHERE id = ?", id);
    this.secrets.delete(id);
    this.sharesMap.delete(id);
    const authRef = this.authorities.get(id);
    if (authRef) {
      this.authorities.delete(id);
      authRef.value = null;
    }
    this.hooks.revoke.run(id, () => {});
  }

  private refreshAuthorities(): void {
    for (const [id, authRef] of this.authorities) {
      const share = this.sharesMap.get(id);
      const next = share ? computeActiveAuthority(id, share.grants) : null;
      if (next === null) {
        this.authorities.delete(id);
        authRef.value = null;
      } else if (authRef.value === null || authRef.value.grants.length !== next.grants.length) {
        authRef.value = next;
      }
    }
  }

  private scheduleNextExpiry(): void {
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    if (this.disposed) return;
    const nextExpiry = nextAccessExpiry(
      Array.from(this.sharesMap.values(), (share) => share.grants),
    );
    if (nextExpiry === undefined) return;
    const now = Date.now();
    const timer = setTimeout(
      () => {
        this.expiryTimer = undefined;
        if (this.disposed) return;
        this.refreshAuthorities();
        this.scheduleNextExpiry();
      },
      Math.min(Math.max(1, nextExpiry - now), MAX_TIMEOUT_MS),
    );
    timer.unref?.();
    this.expiryTimer = timer;
  }
}
