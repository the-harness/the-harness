import type { AgentLoop } from "@harness/agent-loop";
import { inject, onServiceInit } from "@harness/di";
import { createKeyedQueue } from "@harness/gateway";
import { HookSlot } from "@harness/hooks";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import type { SessionId } from "@harness/session-manager";
import { SyncedRecordHost, watchPublish } from "@harness/state-sync";
import type { SessionInteractionService } from "@harness/user-interaction";
import { computed, onScopeDispose, ref, watch, watchEffect, type ComputedRef } from "reactivity";
import {
  RunningSessionStatus,
  SessionStatus,
  WaitingForUserSessionStatus,
  sessionStatusField,
} from "./variants.ts";

export interface SessionStatusHooks {
  readonly status: HookSlot<void, SessionStatus | undefined>;
}

export class SessionStatusService {
  private readonly digest = inject(SessionDigestService);
  private readonly base = ref<SessionStatus | undefined>(undefined);
  private writing = false;

  readonly hooks: SessionStatusHooks = {
    status: new HookSlot(),
  };

  readonly current: ComputedRef<SessionStatus | undefined> = computed(() =>
    this.digest.get(sessionStatusField),
  );

  constructor() {
    let stopEffect: (() => void) | undefined;
    let stopSync: (() => void) | undefined;
    onScopeDispose(() => {
      stopSync?.();
      stopEffect?.();
    });
    onServiceInit(() => {
      this.base.value = this.digest.get(sessionStatusField);
      stopEffect = watchEffect(
        () => {
          const derived = this.hooks.status.run(undefined, () => this.base.value);
          this.writeDigest(derived);
        },
        { flush: "sync" },
      );
      stopSync = watch(
        () => this.digest.get(sessionStatusField),
        (value) => {
          if (!this.writing) this.base.value = value;
        },
        { flush: "sync" },
      );
    });
  }

  static deriveDefaultStatus(
    agentLoop: AgentLoop,
    interaction: SessionInteractionService | undefined,
  ): SessionStatus | undefined {
    if (interaction && interaction.pending.value.length > 0) {
      return WaitingForUserSessionStatus.create();
    }
    if (agentLoop.isRunning.value) {
      return RunningSessionStatus.create();
    }
    return undefined;
  }

  set(status: SessionStatus | undefined): void {
    this.base.value = status;
  }

  private writeDigest(status: SessionStatus | undefined): void {
    this.writing = true;
    try {
      if (status === undefined) {
        this.digest.delete(sessionStatusField);
      } else {
        this.digest.set(sessionStatusField, status);
      }
    } finally {
      this.writing = false;
    }
  }
}

export function recoverSessionStatuses(): void {
  const store = inject(SessionDigestStore);
  for (const digest of store.digests.values()) {
    const current = digest.get(sessionStatusField);
    if (current === undefined) continue;
    const recovered = current.recover();
    if (recovered === undefined) {
      digest.delete(sessionStatusField);
    } else if (recovered !== current) {
      digest.set(sessionStatusField, recovered);
    }
  }
}

export class SessionStatusHostService {
  private readonly store = inject(SessionDigestStore);
  private readonly acknowledgements = createKeyedQueue();

  readonly active = new SyncedRecordHost<SessionStatus>();

  constructor() {
    const project = () => {
      const seen = new Set<SessionId>();
      for (const [sessionId, digest] of this.store.digests) {
        const status = digest.get(sessionStatusField);
        if (status !== undefined) {
          seen.add(sessionId);
          this.active.items.set(sessionId, status);
        }
      }
      for (const sessionId of Array.from(this.active.items.keys())) {
        if (!seen.has(sessionId)) this.active.items.delete(sessionId);
      }
    };
    project();
    watchPublish(() => {
      for (const digest of this.store.digests.values()) digest.get(sessionStatusField);
    }, project);
  }

  acknowledge(sessionId: SessionId, signal?: AbortSignal): Promise<void> {
    return this.acknowledgements.run(sessionId, async () => {
      signal?.throwIfAborted();
      const digest = this.store.digests.get(sessionId);
      if (!digest) return;
      const next = digest.get(sessionStatusField)?.acknowledge();
      if (next === undefined) digest.delete(sessionStatusField);
      else digest.set(sessionStatusField, next);
    });
  }
}
