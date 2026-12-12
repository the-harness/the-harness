import { type AgentLoop, RunErrorMessage } from "@harness/agent-loop";
import type { Context } from "@harness/context";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { createKeyedQueue } from "@harness/gateway";
import { HookSlot } from "@harness/hooks";
import { AbortedErrorInfo } from "@harness/llm";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SyncedRecordHost, watchPublish } from "@harness/state-sync";
import type { SessionInteractionService } from "@harness/user-interaction";
import { computed, onScopeDispose, ref, watchEffect, type ComputedRef } from "reactivity";
import {
  FailedSessionStatus,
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

  readonly hooks: SessionStatusHooks = {
    status: new HookSlot(),
  };

  readonly current: ComputedRef<SessionStatus | undefined> = computed(() =>
    this.digest.get(sessionStatusField),
  );

  constructor() {
    const ready = ref(false);
    const stop = watchEffect(
      () => {
        if (!ready.value) return;
        const derived = this.hooks.status.run(undefined, () => this.base.value);
        this.writeDigest(derived);
      },
      { flush: "sync" },
    );
    onScopeDispose(stop);
    onServiceInit(() => {
      this.base.value = this.digest.get(sessionStatusField);
      ready.value = true;
    });
  }

  // FIXME: deriving status only from agentLoop.isRunning and trailing RunStopMessage in context.pending is unreliable
  static deriveDefaultStatus(
    agentLoop: AgentLoop,
    context: Context,
    interaction: SessionInteractionService | undefined,
  ): SessionStatus | undefined {
    if (interaction && interaction.pending.value.length > 0) {
      return WaitingForUserSessionStatus.create();
    }
    if (agentLoop.isRunning.value) {
      return RunningSessionStatus.create();
    }
    for (let i = context.pending.messages.length - 1; i >= 0; i--) {
      const msg = context.pending.messages[i];
      if (msg instanceof RunErrorMessage) {
        if (msg.error instanceof AbortedErrorInfo) {
          return undefined;
        }
        return FailedSessionStatus.create({ message: msg.error.message });
      }
    }
    return undefined;
  }

  set(status: SessionStatus | undefined): void {
    this.base.value = status;
  }

  private writeDigest(status: SessionStatus | undefined): void {
    if (status === undefined) {
      this.digest.delete(sessionStatusField);
    } else {
      this.digest.set(sessionStatusField, status);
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
  private readonly sessions = optionalInject(SessionManager);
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
      const status = this.sessions?.sessions
        .get(sessionId)
        ?.scope.getOptional(SessionStatusService);
      if (status) {
        status.set(status.current.value?.acknowledge());
        return;
      }
      const digest = this.store.digests.get(sessionId);
      if (!digest) return;
      const next = digest.get(sessionStatusField)?.acknowledge();
      if (next === undefined) digest.delete(sessionStatusField);
      else digest.set(sessionStatusField, next);
    });
  }
}
