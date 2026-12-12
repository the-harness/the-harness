import { AgentLoop, RunErrorMessage, SupplementaryField } from "@harness/agent-loop";
import { AgentPresetRegistry, sessionPresetIdField, type AgentPresetId } from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AbortedErrorInfo,
  Message,
  StreamRetryChunk,
  UserMessage,
} from "@harness/llm";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionUpdatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SyncedValueHost } from "@harness/state-sync";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { computed, type ComputedRef } from "reactivity";
import { notifySteer } from "./steer.ts";
import type { ChatRunEnd, ChatRunId } from "./types.ts";

export { SteeredStopReason } from "./steer.ts";

// Extensible lifecycle hooks for chat run control.
export interface ChatControlHooks {
  readonly runEnd: HookSlot<ChatRunEnd>;
  readonly setupAgent: HookSlot<void>;
}

export function isPendingUserInput(message: Message): message is UserMessage {
  return message instanceof UserMessage && message.meta.get(SupplementaryField) !== true;
}

export function resolveSessionPresetId(
  digestStore: SessionDigestStore | undefined,
  workspaces: WorkspaceCatalog | undefined,
  presets: AgentPresetRegistry,
  sessionId: SessionId,
): AgentPresetId | undefined {
  const digest = digestStore?.digests.get(sessionId);
  const presetId = digest?.get(sessionPresetIdField);
  if (presetId !== undefined) return presetId;
  const workspaceId = digest?.get(sessionWorkspaceIdField);
  const defaultPresetId = workspaces?.resolve(workspaceId)?.defaultPresetId;
  return (
    (defaultPresetId !== undefined ? brand<AgentPresetId>(defaultPresetId) : undefined) ??
    presets.defaultId.value
  );
}

export class ChatControlService {
  readonly hooks: ChatControlHooks = {
    runEnd: new HookSlot(),
    setupAgent: new HookSlot(),
  };
  readonly runId = new SyncedValueHost<ChatRunId | null>(null);
  readonly notice = new SyncedValueHost<string>("");

  private produced = false;
  private failure: string | undefined;
  private reply: string | undefined;

  private readonly digest = inject(SessionDigestService);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly sessions = optionalInject(SessionManager);
  private readonly workspaces = optionalInject(WorkspaceCatalog);
  private readonly presetRegistry = inject(AgentPresetRegistry);
  private readonly sessionId = this.digest.id;

  readonly isRunning: ComputedRef<boolean> = computed(() => this.runId.value !== null);

  start(message: UserMessage): void {
    if (!this.sessions || this.sessions.sessions.get(this.sessionId)?.draft !== true) {
      throw new Error("start() can only be called on a draft session.");
    }
    this.digest.set(sessionUpdatedAtField, Date.now());
    this.sessions.undraft(this.sessionId);
    const context = this.sessions?.sessions.get(this.sessionId)?.scope.getOptional(Context);
    if (!context) throw new Error("A draft session has no context yet.");
    context.pending.messages.push(message);
  }

  abort(): boolean {
    const loop = this.sessions?.sessions.get(this.sessionId)?.scope.getOptional(AgentLoop);
    if (!loop?.isRunning.value) return false;
    loop.abort(AbortedErrorInfo.create({}));
    return true;
  }

  steer(): void {
    const loop = this.sessions?.sessions.get(this.sessionId)?.scope.getOptional(AgentLoop);
    if (this.isRunning.value && loop) notifySteer(loop);
  }

  dispose(): void {
    this.abort();
  }

  setRetryNotice(event: StreamRetryChunk): void {
    const seconds = Math.max(1, Math.ceil(event.delayMs / 1000));
    this.notice.value = `Retrying (${event.attempt}/${event.maxRetries}) in ${seconds}s: ${event.message}`;
  }

  clearRetryNotice(): void {
    if (this.notice.value) {
      this.notice.value = "";
    }
  }

  markProduced(): void {
    this.produced = true;
  }

  recordReply(text: string): void {
    this.reply = text;
  }

  recordFailure(message: string): void {
    this.failure = message;
  }

  beginRun(): void {
    const presetId = resolveSessionPresetId(
      this.digestStore,
      this.workspaces,
      this.presetRegistry,
      this.sessionId,
    );
    if (presetId !== undefined && this.digest.get(sessionPresetIdField) !== presetId) {
      this.digest.set(sessionPresetIdField, presetId);
    }
    this.produced = false;
    this.failure = undefined;
    this.reply = undefined;
    this.runId.value = brand<ChatRunId>(crypto.randomUUID());
    this.notice.value = "";
  }

  finishRun(context: Context): void {
    let stopMessage: RunErrorMessage | undefined;
    for (let i = context.pending.messages.length - 1; i >= 0; i--) {
      const msg = context.pending.messages[i];
      if (msg instanceof RunErrorMessage) {
        stopMessage = msg;
        break;
      }
    }
    const stopReason = stopMessage?.error;
    const isAborted = stopReason instanceof AbortedErrorInfo;
    if (stopReason !== undefined && !isAborted && stopReason.message) {
      this.failure = stopReason.message;
    }

    const end: ChatRunEnd = isAborted
      ? { stopReason: "aborted" }
      : this.failure !== undefined
        ? { stopReason: "error", error: this.failure }
        : { stopReason: "completed", reply: this.reply };

    let notice = "";
    if ((isAborted || this.failure !== undefined) && !this.produced) {
      const returned = context.pending.messages.some(isPendingUserInput);
      notice =
        this.failure !== undefined && returned
          ? `Request failed: ${this.failure} — message returned to queue.`
          : this.failure !== undefined
            ? `Request failed: ${this.failure}`
            : "";
    } else {
      if ((stopReason === undefined || isAborted) && context.pending.messages.length > 0) {
        context.batch();
      }
      notice = this.failure !== undefined ? `Request failed: ${this.failure}` : "";
    }

    this.runId.value = null;
    this.notice.value = notice;
    this.hooks.runEnd.run(end);
  }
}
