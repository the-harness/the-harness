import { inject, onServiceInit, optionalInject } from "@harness/di";
import { SessionDigest, SessionDigestStore } from "@harness/session-digest";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SyncedRecordHost, watchPublish } from "@harness/state-sync";
import { shallowReactive, type ShallowReactive } from "reactivity";
import { z } from "zod";

export const sessionPinnedAtField = SessionDigest.defineField(
  "core:session:pinnedAt",
  z.number(),
);

export class SessionPinService {
  private readonly store = inject(SessionDigestStore);
  private readonly sessions = optionalInject(SessionManager);
  private readonly entries = shallowReactive(new Map<SessionId, number>());
  readonly host = new SyncedRecordHost<number>();

  get pinned(): ShallowReactive<ReadonlyMap<SessionId, number>> {
    return this.entries;
  }

  constructor() {
    const project = () => {
      const seen = new Set<SessionId>();
      for (const [id, digest] of this.store.digests) {
        const at = digest.get(sessionPinnedAtField);
        if (at === undefined) continue;
        seen.add(id);
        this.entries.set(id, at);
        this.host.items.set(id, at);
      }
      for (const id of Array.from(this.entries.keys())) {
        if (!seen.has(id)) {
          this.entries.delete(id);
          this.host.items.delete(id);
        }
      }
    };
    project();
    watchPublish(() => {
      for (const digest of this.store.digests.values()) {
        digest.get(sessionPinnedAtField);
      }
    }, project);

    onServiceInit(() => {
      if (!this.sessions) return;
      for (const [id, digest] of this.store.digests) {
        if (digest.has(sessionPinnedAtField) && !this.sessions.sessions.has(id)) {
          digest.delete(sessionPinnedAtField);
        }
      }
    });
  }

  get(id: SessionId): number | undefined {
    return this.entries.get(id);
  }

  isPinned(id: SessionId): boolean {
    return this.entries.has(id);
  }

  pin(id: SessionId): void {
    if (this.sessions && !this.sessions.sessions.has(id)) return;
    const digest = this.store.get(id);
    if (digest.has(sessionPinnedAtField)) return;
    digest.set(sessionPinnedAtField, Date.now());
  }

  unpin(id: SessionId): void {
    this.store.digests.get(id)?.delete(sessionPinnedAtField);
  }
}
