import { brand } from "@harness/brand";
import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import { SessionDigestStore } from "@harness/session-digest";
import { sessionParentIdField } from "@harness/session-digest/types";
import type { SessionId } from "@harness/session-manager/types";
import {
  computed,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
  type ShallowReactive,
} from "reactivity";
import { detectCacheBusts, summarizeSessionRecords } from "./aggregation.ts";
import { TokenUsageStore, type FamilyCacheHandle } from "./store.ts";
import type {
  CacheBustEvent,
  SessionTokenUsageSummary,
  TokenUsageRecord,
} from "./types.ts";

export interface SessionTokenUsageServiceOptions {
  readonly id?: SessionId;
}

export class SessionTokenUsageService {
  readonly own: ComputedRef<SessionTokenUsageSummary>;
  readonly family: ComputedRef<SessionTokenUsageSummary>;
  readonly cacheBusts: ComputedRef<readonly CacheBustEvent[]>;

  protected readonly store = inject(TokenUsageStore);
  protected readonly digests = optionalInject(SessionDigestStore);
  protected readonly currentScope = inject(CurrentScope);

  private readonly explicitId: SessionId | undefined;
  private readonly sessionIdRef = shallowRef<SessionId | undefined>(undefined);
  private readonly rootSessionIdRef = shallowRef<SessionId | undefined>(undefined);
  private readonly familyRecordsRef = shallowRef<ShallowReactive<TokenUsageRecord[]> | undefined>(
    undefined,
  );
  private readonly ownRecords: ComputedRef<readonly TokenUsageRecord[]>;
  readonly subtreeRecords: ComputedRef<readonly TokenUsageRecord[]>;
  private familyHandle?: FamilyCacheHandle;
  private disposed = false;

  get id(): SessionId {
    const resolved = this.sessionIdRef.value ?? this.explicitId;
    if (!resolved) {
      throw new Error("SessionTokenUsageService is not initialized yet.");
    }
    return resolved;
  }

  constructor(options: SessionTokenUsageServiceOptions = {}) {
    this.explicitId = options.id;
    if (options.id !== undefined) {
      this.sessionIdRef.value = options.id;
    }

    this.ownRecords = computed(() => {
      const sessionId = this.sessionIdRef.value;
      const records = this.familyRecordsRef.value;
      if (!sessionId || !records) return [];
      return records.filter((record) => record.sessionId === sessionId);
    });

    this.subtreeRecords = computed(() => {
      const sessionId = this.sessionIdRef.value;
      const rootSessionId = this.rootSessionIdRef.value;
      const records = this.familyRecordsRef.value;
      if (!sessionId || !records || records.length === 0) return [];
      if (sessionId === rootSessionId) return records;

      // Reconstruct strict descendant subtree via session_id -> parent_session_id so archived/removed subagents are preserved.
      const childrenByParent = new Map<SessionId, Set<SessionId>>();
      const addEdge = (parent: SessionId, child: SessionId) => {
        let children = childrenByParent.get(parent);
        if (!children) {
          children = new Set<SessionId>();
          childrenByParent.set(parent, children);
        }
        children.add(child);
      };

      for (const record of records) {
        if (record.parentSessionId !== undefined && record.sessionId !== undefined) {
          addEdge(record.parentSessionId, record.sessionId);
        }
      }
      if (this.digests) {
        for (const [id, digest] of this.digests.digests) {
          const parentId = digest.get(sessionParentIdField);
          if (parentId !== undefined) {
            addEdge(parentId, id);
          }
        }
      }

      const subtree = new Set<SessionId>([sessionId]);
      const queue: SessionId[] = [sessionId];
      while (queue.length > 0) {
        const current = queue.shift()!;
        const children = childrenByParent.get(current);
        if (!children) continue;
        for (const child of children) {
          if (!subtree.has(child)) {
            subtree.add(child);
            queue.push(child);
          }
        }
      }

      return records.filter(
        (record) => record.sessionId !== undefined && subtree.has(record.sessionId),
      );
    });

    this.own = computed(() => {
      const sessionId = this.sessionIdRef.value ?? brand<SessionId>("");
      return summarizeSessionRecords(sessionId, this.ownRecords.value);
    });

    this.family = computed(() => {
      const sessionId = this.sessionIdRef.value ?? brand<SessionId>("");
      return summarizeSessionRecords(sessionId, this.subtreeRecords.value);
    });

    this.cacheBusts = computed(() => {
      const sessionId = this.sessionIdRef.value;
      if (!sessionId) return [];
      return detectCacheBusts(sessionId, this.ownRecords.value);
    });

    onServiceInit(async () => {
      if (this.disposed) return;
      const sessionId = this.explicitId ?? brand<SessionId>(this.currentScope.id);
      this.sessionIdRef.value = sessionId;
      const rootSessionId = this.store.resolveRootSessionId(sessionId);
      this.rootSessionIdRef.value = rootSessionId;
      const handle = await this.store.acquireFamily(rootSessionId);
      if (this.disposed) {
        handle.release();
        return;
      }
      this.familyHandle = handle;
      this.familyRecordsRef.value = handle.records;
    });

    onScopeDispose(() => {
      this.disposed = true;
      this.familyHandle?.release();
      this.familyHandle = undefined;
      this.familyRecordsRef.value = undefined;
    });
  }
}
