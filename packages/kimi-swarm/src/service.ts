import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { Context } from "@harness/context";
import { inject, optionalInject, type Scope } from "@harness/di";
import { KimiSubagentService } from "@harness/kimi-subagent";
import {
  AssistantMessage,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { SqliteService } from "@harness/sqlite";
import { SyncedValueHost } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { onScopeDispose, watch } from "reactivity";
import {
  AgentRunBatch,
  type QueuedSwarmTask,
  type SwarmBatchRunResult,
} from "./agentRunBatch.ts";
import {
  mixedAgentSwarmDeniedMessage,
  multipleAgentSwarmDeniedMessage,
  SWARM_ENTER_REMINDER,
  SWARM_EXIT_REMINDER,
} from "./prompts.ts";
import type {
  SwarmMemberPhase,
  SwarmMemberSnapshot,
  SwarmModeState,
  SwarmModeTrigger,
  SwarmRunSnapshot,
} from "./types.ts";

const DEFAULT_SWARM_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const SWARM_TIMEOUT_ENV = "KIMI_CODE_SWARM_TIMEOUT_MS";
const SWARM_SYNC_THROTTLE_MS = 80;

export class SwarmSlashCommand extends BuiltinSlashCommand {
  override readonly name = "swarm";
  override readonly description = "Toggle agent swarm mode or run a task in swarm mode";
  override readonly argumentHint = "[on|off|<task>]";
}

export function resolveSwarmTimeoutMs(): number {
  const raw = process.env[SWARM_TIMEOUT_ENV];
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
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

interface PersistedSwarmModeRow {
  readonly session_id: string;
  readonly active: number;
  readonly trigger: SwarmModeTrigger | null;
  readonly reminder_delivered: number;
  readonly needs_exit_reminder: number;
}

/** 会话级 AgentSwarm 服务：管理 /swarm 模式、批调度、限流重试与实时网格状态同步。 */
export class KimiSwarmService {
  readonly sessionId: string;
  readonly modeHost = new SyncedValueHost<SwarmModeState>({
    active: false,
    trigger: null,
    reminderDelivered: false,
  });
  readonly runsHost = new SyncedValueHost<Record<string, SwarmRunSnapshot>>({});

  private readonly sessionManager = optionalInject(SessionManager);
  private readonly subagents = inject(KimiSubagentService);
  private readonly sqlite = optionalInject(SqliteService);
  private readonly presets = optionalInject(AgentPresetRegistry);
  private readonly workspaces = optionalInject(WorkspaceCatalog);

  private get sessionScope(): Scope | undefined {
    return this.sessionManager?.get(this.sessionId);
  }
  private readonly catalog = inject(SessionCatalog);
  private readonly slashCommands = inject(SlashCommandRegistry);
  private readonly runs = new Map<string, SwarmRunSnapshot>();
  private readonly activeBatches = new Map<string, AbortController>();
  private readonly mountedLoops = new WeakSet<AgentLoop>();
  private readonly enterListeners = new Set<() => void>();
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private syncDirty = false;
  private externalVeto: (() => string | undefined) | undefined;
  private needsExitReminder = false;

  constructor(sessionId: string) {
    this.sessionId = sessionId;

    if (this.sqlite) {
      this.sqlite.createTable(
        "kimi_swarm_mode",
        "session_id TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 0, trigger TEXT, " +
          "reminder_delivered INTEGER NOT NULL DEFAULT 0, needs_exit_reminder INTEGER NOT NULL DEFAULT 0",
      );
      const row = this.sqlite.read<PersistedSwarmModeRow>(
        "SELECT * FROM kimi_swarm_mode WHERE session_id = ?",
        this.sessionId,
      )[0];
      if (row) {
        this.needsExitReminder = row.needs_exit_reminder === 1;
        this.modeHost.value = {
          active: row.active === 1,
          trigger: row.trigger,
          reminderDelivered: row.reminder_delivered === 1,
        };
      }
    }

    const command = new SwarmSlashCommand();
    command.execute = (args?: string) => {
      const arg = args?.trim() ?? "";
      const lower = arg.toLowerCase();
      if (lower === "off") {
        this.exit();
        return;
      }
      if (arg.length === 0) {
        if (this.isActive) this.exit();
        else this.enter("command");
        return;
      }
      if (lower === "on") {
        this.enter("command");
        return;
      }
      this.enter("task");
    };

    this.slashCommands.hooks.collect.use((_, next) =>
      this.isKimiSession() ? [...next(), command] : next(),
    );

    const stopPresetWatch = watch(
      () => this.catalog.get(this.sessionId)?.presetId,
      (presetId) => {
        if (presetId !== undefined && presetId !== "kimi-coding-agent" && this.isActive) {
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

  private isKimiSession(): boolean {
    const summary = this.catalog.get(this.sessionId);
    const effectivePreset =
      summary?.presetId ??
      this.workspaces?.resolve(summary?.workspaceId)?.defaultPresetId ??
      this.presets?.defaultId;
    return effectivePreset === "kimi-coding-agent";
  }

  private persistModeState(): void {
    if (!this.sqlite) return;
    const state = this.modeHost.value;
    this.sqlite.write(() => [
      [
        `INSERT INTO kimi_swarm_mode (
          session_id, active, trigger, reminder_delivered, needs_exit_reminder
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          active = excluded.active,
          trigger = excluded.trigger,
          reminder_delivered = excluded.reminder_delivered,
          needs_exit_reminder = excluded.needs_exit_reminder`,
        this.sessionId,
        state.active ? 1 : 0,
        state.trigger,
        state.reminderDelivered ? 1 : 0,
        this.needsExitReminder ? 1 : 0,
      ],
    ]);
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

  get isActive(): boolean {
    return this.modeHost.value.active;
  }

  get mode(): SwarmModeState {
    return this.modeHost.value;
  }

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
        this.modeHost.value = { ...current, trigger: "command" };
        this.persistModeState();
      }
      return this.modeHost.value;
    }
    this.modeHost.value = {
      active: true,
      trigger,
      reminderDelivered: false,
    };
    this.persistModeState();
    return this.modeHost.value;
  }

  exit(): SwarmModeState {
    const current = this.modeHost.value;
    if (!current.active) return current;
    if (current.reminderDelivered) {
      this.needsExitReminder = true;
    }
    this.modeHost.value = {
      active: false,
      trigger: null,
      reminderDelivered: false,
    };
    this.persistModeState();
    return this.modeHost.value;
  }

  mountAgentHooks(): void {
    const loop = this.sessionScope?.getOptional(AgentLoop);
    const context = this.sessionScope?.getOptional(Context);
    const toolCall = this.sessionScope?.getOptional(ToolCallService);
    if (!loop || !context || !toolCall || this.mountedLoops.has(loop)) return;
    this.mountedLoops.add(loop);

    loop.hooks.transformContext.use(async (input, next) => {
      const payload = await next(input);
      if (this.modeHost.value.active && !this.modeHost.value.reminderDelivered) {
        this.needsExitReminder = false;
        this.modeHost.value = { ...this.modeHost.value, reminderDelivered: true };
        this.persistModeState();
        const reminder = UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${SWARM_ENTER_REMINDER}\n</system-reminder>` })],
          meta: new MessageMeta().set(SupplementaryField, true),
        });
        context.pending.push(reminder);
        return { ...payload, messages: [...payload.messages, reminder] };
      }
      if (!this.modeHost.value.active && this.needsExitReminder) {
        this.needsExitReminder = false;
        this.persistModeState();
        const exitReminder = UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${SWARM_EXIT_REMINDER}\n</system-reminder>` })],
          meta: new MessageMeta().set(SupplementaryField, true),
        });
        context.pending.push(exitReminder);
        return { ...payload, messages: [...payload.messages, exitReminder] };
      }
      return payload;
    });

    // Enforce AgentSwarm exclusive tool batch rule on the latest AssistantMessage in pending.
    toolCall.hooks.execute.use(async (input, next) => {
      if (this.isActive) {
        const assistant = [...context.pending]
          .reverse()
          .find(
            (msg): msg is AssistantMessage =>
              msg instanceof AssistantMessage &&
              msg.content.some((b) => b instanceof ToolCallBlock && b.id === input.call.id),
          );
        if (assistant) {
          const calls = assistant.content.filter(
            (b): b is ToolCallBlock => b instanceof ToolCallBlock,
          );
          const swarmCount = calls.filter((c) => c.name === "AgentSwarm").length;
          if (swarmCount > 1 || (swarmCount === 1 && calls.length > 1)) {
            const denial =
              swarmCount > 1
                ? multipleAgentSwarmDeniedMessage(calls.length > swarmCount)
                : mixedAgentSwarmDeniedMessage();
            return ToolResultMessage.create({
              toolCallId: input.call.id,
              toolName: input.call.name,
              content: [TextBlock.create({ text: denial })],
              isError: true,
            });
          }
        }
      }
      return next();
    });

    // Auto-exit swarm mode synchronously after `/swarm <task>` turn ends.
    let wasRunning = loop.isRunning;
    const stopWatch = watch(
      () => loop.isRunning,
      (running) => {
        if (wasRunning && !running) {
          const trigger = this.modeHost.value.trigger;
          if (trigger === "task" || trigger === "tool") {
            this.exit();
          }
        }
        wasRunning = running;
      },
      { flush: "sync" },
    );
    onScopeDispose(stopWatch);
  }

  abortSwarm(toolCallId: string): boolean {
    const controller = this.activeBatches.get(toolCallId);
    if (!controller) return false;
    controller.abort("Stopped by user");
    return true;
  }

  async runBatch<T>(input: {
    readonly toolCallId: string;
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
              fork: task.fork,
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
