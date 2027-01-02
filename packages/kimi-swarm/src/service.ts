import { sessionPresetField } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { ChatQueueService } from "@harness/chat-queue";
import { NoticeMessage } from "@harness/chat-transcript";
import { Context, ContextState } from "@harness/context";
import { CurrentScope, inject, optionalInject } from "@harness/di";
import { KimiSubagentService } from "@harness/kimi-subagent";
import { TextBlock, UserMessage, type ToolCallId } from "@harness/llm";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import type { SessionId } from "@harness/session-manager/types";
import { SyncedValueHost } from "@harness/state-sync";
import { computed, onScopeDispose, watch, type ComputedRef } from "reactivity";
import { z } from "zod";
import {
  AgentRunBatch,
  type QueuedSwarmTask,
  type SwarmBatchRunResult,
} from "./agentRunBatch.ts";
import { SWARM_ENTER_REMINDER, SWARM_EXIT_REMINDER } from "./prompts.ts";
import {
  type SwarmMemberPhase,
  type SwarmMemberSnapshot,
  type SwarmModeState,
  type SwarmModeTrigger,
  type SwarmRunSnapshot,
} from "./types.ts";

const DEFAULT_SWARM_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const SWARM_SYNC_THROTTLE_MS = 80;

export function resolveSwarmTimeoutMs(): number {
  return DEFAULT_SWARM_TIMEOUT_MS;
}

function firstLinePreview(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1);
}

const PersistedSwarmModeSchema = z.object({
  active: z.boolean(),
  trigger: z.enum(["command", "task", "tool"]).nullable(),
  reminderDelivered: z.boolean(),
});

const DEFAULT_SWARM_MODE: SwarmModeState = {
  active: false,
  trigger: null,
  reminderDelivered: false,
};

export const KimiSwarmModeField = ContextState.defineField(
  "kimi:swarm:mode",
  PersistedSwarmModeSchema,
);

export class KimiSwarmService {
  readonly sessionId = brand<SessionId>(
    optionalInject(SessionDigestService)?.id ?? inject(CurrentScope).id,
  );
  readonly modeHost = new SyncedValueHost<SwarmModeState>({
    active: false,
    trigger: null,
    reminderDelivered: false,
  });
  readonly runsHost = new SyncedValueHost<Record<string, SwarmRunSnapshot>>({});

  private readonly context = optionalInject(Context);
  private readonly queue = optionalInject(ChatQueueService);
  private readonly subagents = inject(KimiSubagentService);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly runs = new Map<ToolCallId, SwarmRunSnapshot>();
  private readonly activeBatches = new Map<ToolCallId, AbortController>();
  private readonly enterListeners = new Set<() => void>();
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private syncDirty = false;
  private externalVeto: (() => string | undefined) | undefined;
  private needsExitReminder = false;

  constructor() {
    watch(
      () => this.context?.state.get(KimiSwarmModeField) ?? DEFAULT_SWARM_MODE,
      (saved) => {
        this.modeHost.value = {
          active: saved.active,
          trigger: saved.trigger,
          reminderDelivered: saved.reminderDelivered,
        };
      },
      { immediate: true, flush: "sync" },
    );

    const stopPresetWatch = watch(
      () => this.digestStore?.digests.get(this.sessionId)?.get(sessionPresetField)?.id,
      (presetId) => {
        if (
          presetId !== undefined &&
          presetId !== brand<AgentPresetId>("kimi-coding-agent") &&
          this.isActive.value
        ) {
          this.exit();
        }
      },
    );
    onScopeDispose(stopPresetWatch);

    onScopeDispose(() => {
      if (this.syncTimer !== undefined) clearTimeout(this.syncTimer);
      for (const controller of this.activeBatches.values()) {
        controller.abort("Scope disposed");
      }
    });
  }

  async executeSlashCommand(args?: string): Promise<void> {
    const arg = args?.trim() ?? "";
    const lower = arg.toLowerCase();
    if (lower === "off") {
      this.exit();
      this.context?.pending.push(NoticeMessage.create({ text: "Swarm mode deactivated" }));
      return;
    }
    if (arg.length === 0) {
      if (this.isActive.value) {
        this.exit();
        this.context?.pending.push(NoticeMessage.create({ text: "Swarm mode deactivated" }));
        return;
      }
      this.enter("command");
      this.context?.pending.push(NoticeMessage.create({ text: "Swarm mode activated" }));
      return;
    }
    if (lower === "on") {
      this.enter("command");
      this.context?.pending.push(NoticeMessage.create({ text: "Swarm mode activated" }));
      return;
    }
    await this.queue?.hooks.validateSubmit.run(undefined, () => undefined);
    this.enter("task");
    await this.queue?.submit({
      message: UserMessage.create({
        content: [TextBlock.create({ text: arg })],
      }),
    });
  }

  private setModeState(next: SwarmModeState): void {
    if (this.context) {
      this.context.state.set(KimiSwarmModeField, {
        active: next.active,
        trigger: next.trigger,
        reminderDelivered: next.reminderDelivered,
      });
    } else {
      this.modeHost.value = next;
    }
  }

  onEnter(listener: () => void): () => void {
    this.enterListeners.add(listener);
    return () => {
      this.enterListeners.delete(listener);
    };
  }

  setModeVeto(veto: () => string | undefined): void {
    this.externalVeto = veto;
  }

  readonly isActive: ComputedRef<boolean> = computed(() => this.modeHost.value.active);
  readonly mode: ComputedRef<SwarmModeState> = computed(() => this.modeHost.value);

  enter(trigger: SwarmModeTrigger): SwarmModeState {
    if (trigger === "tool") {
      throw new Error("Only the user can turn on swarm mode.");
    }
    const veto = this.externalVeto?.();
    if (veto !== undefined) {
      throw new Error(veto);
    }
    for (const listener of this.enterListeners) {
      listener();
    }
    this.needsExitReminder = false;
    const current = this.modeHost.value;
    if (current.active) {
      if (trigger === "command" && current.trigger !== "command") {
        this.setModeState({ ...current, trigger: "command" });
      }
      return this.modeHost.value;
    }
    this.setModeState({
      active: true,
      trigger,
      reminderDelivered: false,
    });
    return this.modeHost.value;
  }

  exit(): SwarmModeState {
    const current = this.modeHost.value;
    if (!current.active) return current;
    if (current.reminderDelivered) {
      this.needsExitReminder = true;
    }
    this.setModeState({
      active: false,
      trigger: null,
      reminderDelivered: false,
    });
    return this.modeHost.value;
  }

  consumeTurnReminder(): string | undefined {
    if (this.modeHost.value.active && !this.modeHost.value.reminderDelivered) {
      this.needsExitReminder = false;
      this.setModeState({ ...this.modeHost.value, reminderDelivered: true });
      return SWARM_ENTER_REMINDER;
    }
    if (!this.modeHost.value.active && this.needsExitReminder) {
      this.needsExitReminder = false;
      return SWARM_EXIT_REMINDER;
    }
    return undefined;
  }

  abortSwarm(toolCallId: ToolCallId): boolean {
    const controller = this.activeBatches.get(toolCallId);
    if (!controller) return false;
    controller.abort("Stopped by user");
    return true;
  }

  async runBatch<T>(input: {
    readonly toolCallId: ToolCallId;
    readonly description: string;
    readonly subagentType: string;
    readonly tasks: readonly QueuedSwarmTask<T>[];
    readonly signal: AbortSignal;
  }): Promise<readonly SwarmBatchRunResult<T>[]> {
    const startedAt = Date.now();
    const batchController = new AbortController();
    this.activeBatches.set(input.toolCallId, batchController);
    const stopActiveMembers = (reason: string) => {
      const run = this.runs.get(input.toolCallId);
      if (!run) return;
      for (const member of run.members) {
        if (
          member.agentId &&
          (member.phase === "running" || member.phase === "queued" || member.phase === "suspended" || member.phase === "pending")
        ) {
          this.subagents.stop(member.agentId, reason);
        }
      }
    };
    const onBatchSignalAbort = () => {
      const r = batchController.signal.reason;
      const reason = r instanceof Error ? r.message : r !== undefined ? String(r) : "Stopped by user";
      stopActiveMembers(reason);
    };
    batchController.signal.addEventListener("abort", onBatchSignalAbort, { once: true });
    const onExternalAbort = () => batchController.abort(input.signal.reason ?? "Aborted");
    if (input.signal.aborted) onExternalAbort();
    else input.signal.addEventListener("abort", onExternalAbort, { once: true });

    const batchTasks: QueuedSwarmTask<T>[] = input.tasks.map((task) =>
      task.signal === input.signal ? { ...task, signal: undefined } : task,
    );

    const modelInfo = this.subagents.resolveModelSelection(input.tasks[0]?.model);
    const members: SwarmMemberSnapshot[] = input.tasks.map((task) => ({
      index: task.swarmIndex,
      key: `${input.toolCallId}:${String(task.swarmIndex)}`,
      kind: task.kind,
      agentId: task.resumeAgentId,
      profileName: task.profileName,
      item: task.swarmItem,
      prompt: task.prompt,
      phase: "queued",
      ticks: 0,
      model: modelInfo.displayModel || undefined,
      thinkingEffort: modelInfo.thinkingEffort,
    }));

    this.upsertRun(
      {
        toolCallId: input.toolCallId,
        description: input.description,
        subagentType: input.subagentType,
        model: modelInfo.displayModel || undefined,
        thinkingEffort: modelInfo.thinkingEffort,
        inputComplete: true,
        members,
        failed: false,
        aborted: false,
        startedAt,
      },
      true,
    );

    const stopAgentWatch = watch(
      () => this.subagents.agentsHost.value,
      (agents) => {
        const run = this.runs.get(input.toolCallId);
        if (!run) return;
        let changed = false;
        const nextMembers = run.members.map((member) => {
          if (!member.agentId) return member;
          const snap = agents[member.agentId];
          if (!snap) return member;
          const ticks = Math.max(member.ticks, 1 + snap.toolCount);
          const ongoing = snap.ongoingToolCalls.at(-1);
          const ongoingLabel = ongoing
            ? ongoing.target
              ? `${ongoing.name} (${ongoing.target})`
              : ongoing.name
            : undefined;
          const latestText =
            firstLinePreview(snap.latestTextTail) ??
            ongoingLabel ??
            firstLinePreview(snap.latestToolOutputTail) ??
            firstLinePreview(snap.latestThinkingTail) ??
            member.latestText;
          if (ticks === member.ticks && latestText === member.latestText) return member;
          changed = true;
          return { ...member, ticks, latestText };
        });
        if (changed) {
          this.upsertRun({ ...run, members: nextMembers }, false);
        }
      },
    );

    const updateMember = (
      index: number,
      patch: Partial<SwarmMemberSnapshot>,
      immediate: boolean,
    ) => {
      const run = this.runs.get(input.toolCallId);
      if (!run) return;
      const nextMembers = run.members.map((m) => (m.index === index ? { ...m, ...patch } : m));
      this.upsertRun({ ...run, members: nextMembers }, immediate);
    };

    try {
      const batch = new AgentRunBatch<T>(
        {
          spawn: async (task, signal, onReady) => {
            const handle = await this.subagents.launch({
              prompt: task.prompt,
              description: task.description,
              profileName: task.profileName,
              model: task.model,
              parentToolCallId: task.parentToolCallId,
              swarmIndex: task.swarmIndex,
              swarmItem: task.swarmItem,
              timeoutMs: task.timeoutMs,
              signal,
              onReady,
              registerTask: false,
            });
            return handle;
          },
          resume: async (agentId, task, signal, onReady) => {
            const handle = await this.subagents.launch({
              resumeAgentId: agentId,
              prompt: task.prompt,
              description: task.description,
              parentToolCallId: task.parentToolCallId,
              swarmIndex: task.swarmIndex,
              swarmItem: task.swarmItem,
              timeoutMs: task.timeoutMs,
              signal,
              onReady,
              registerTask: false,
            });
            return handle;
          },
          retry: async (agentId, task, signal, onReady) => {
            const handle = await this.subagents.launch({
              resumeAgentId: agentId,
              prompt: task.prompt,
              description: task.description,
              parentToolCallId: task.parentToolCallId,
              swarmIndex: task.swarmIndex,
              swarmItem: task.swarmItem,
              timeoutMs: task.timeoutMs,
              signal,
              onReady,
              registerTask: false,
            });
            return handle;
          },
          suspended: ({ task, agentId, reason }) => {
            updateMember(
              task.swarmIndex,
              { agentId, phase: "suspended", suspendedReason: reason },
              true,
            );
          },
          abandoned: ({ task, agentId, outcome, error }) => {
            this.subagents.stop(agentId, error ?? "Stopped by user");
            updateMember(
              task.swarmIndex,
              {
                agentId,
                phase: outcome === "cancelled" ? "cancelled" : "failed",
                failureText: error,
                endedAt: Date.now(),
              },
              true,
            );
          },
        },
        batchTasks,
        {
          signal: batchController.signal,
          onStarted: (task, handle) => {
            updateMember(
              task.swarmIndex,
              {
                agentId: handle.agentId,
                phase: "running",
                ticks: 1,
                model: handle.model,
                thinkingEffort: handle.thinkingEffort,
                startedAt: Date.now(),
              },
              true,
            );
          },
          onSettled: (result) => {
            const phase: SwarmMemberPhase =
              result.status === "completed"
                ? "completed"
                : result.status === "aborted"
                  ? "cancelled"
                  : "failed";
            updateMember(
              result.task.swarmIndex,
              {
                ...(result.agentId !== undefined ? { agentId: result.agentId } : {}),
                phase,
                ...(result.status === "completed"
                  ? { completedText: firstLinePreview(result.result) ?? "Done" }
                  : { failureText: firstLinePreview(result.error) ?? "Failed" }),
                endedAt: Date.now(),
              },
              true,
            );
          },
        },
      );

      const results = await batch.run();
      const run = this.runs.get(input.toolCallId);
      if (run) {
        const aborted = batchController.signal.aborted || results.every((r) => r.status === "aborted");
        const failed =
          !aborted &&
          results.some((r) => r.status === "failed") &&
          results.every((r) => r.status !== "completed");
        this.upsertRun(
          {
            ...run,
            aborted,
            failed,
            endedAt: Date.now(),
          },
          true,
        );
      }
      return results;
    } catch (error) {
      const run = this.runs.get(input.toolCallId);
      if (run) {
        this.upsertRun({ ...run, failed: true, endedAt: Date.now() }, true);
      }
      throw error;
    } finally {
      stopAgentWatch();
      batchController.signal.removeEventListener("abort", onBatchSignalAbort);
      input.signal.removeEventListener("abort", onExternalAbort);
      this.activeBatches.delete(input.toolCallId);
    }
  }

  private upsertRun(run: SwarmRunSnapshot, flushNow: boolean): void {
    this.runs.set(run.toolCallId, run);
    if (flushNow) {
      this.flushRunsHost();
    } else {
      this.syncDirty = true;
      if (this.syncTimer === undefined) {
        this.syncTimer = setTimeout(() => {
          this.syncTimer = undefined;
          if (this.syncDirty) this.flushRunsHost();
        }, SWARM_SYNC_THROTTLE_MS);
      }
    }
  }

  private flushRunsHost(): void {
    this.syncDirty = false;
    const record: Record<string, SwarmRunSnapshot> = {};
    for (const [id, run] of this.runs) {
      record[id] = run;
    }
    this.runsHost.value = record;
  }
}
