import { AgentLoop } from "@harness/agent-loop";
import { ChatQueueService } from "@harness/chat-queue";
import { NoticeMessage } from "@harness/chat-transcript";
import { Context, ContextState } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { CurrentScope, inject, optionalInject } from "@harness/di";
import { generateSubagentId, KimiSubagentService, type KimiSubagentId } from "@harness/kimi-subagent";
import { KimiSwarmService } from "@harness/kimi-swarm";
import { TextBlock, UserMessage, type ToolCallId } from "@harness/llm";
import { brand } from "@harness/brand";
import { SessionDigestService } from "@harness/session-digest";
import type { SessionId } from "@harness/session-manager/types";
import { SyncedValueHost } from "@harness/state-sync";
import { computed, watch, type ComputedRef } from "reactivity";
import { z } from "zod";
import {
  TOWER_MODE_EXIT_REMINDER,
  TOWER_MODE_FULL_REMINDER,
  TOWER_MODE_SPARSE_REMINDER,
  TOWER_WORKER_PROFILE,
} from "./prompts.ts";
import { TowerStore } from "./store.ts";
import type { TowerModeState } from "./types.ts";

const PersistedTowerModeSchema = z.object({
  active: z.boolean(),
});

export const KimiTowerModeField = ContextState.defineField("kimi:tower:mode", PersistedTowerModeSchema);

export interface WorkerBinding {
  readonly name: string;
  readonly kind: "worker" | "reviewer";
  readonly missionId?: string;
  readonly reviewTarget?: string;
  readonly worktree?: string;
  readonly branch: string;
}

export class KimiTowerService {
  readonly sessionId = brand<SessionId>(
    optionalInject(SessionDigestService)?.id ?? inject(CurrentScope).id,
  );
  readonly modeHost = new SyncedValueHost<TowerModeState>({
    active: false,
    initialized: false,
    missionCount: 0,
    activeWorkers: 0,
    unreadInbox: 0,
  });

  private readonly context = optionalInject(Context);
  private readonly queue = optionalInject(ChatQueueService);
  private readonly cwdService = optionalInject(CwdService);
  private readonly subagents = inject(KimiSubagentService);
  private readonly swarm = inject(KimiSwarmService);
  private readonly workerBindings = new Map<KimiSubagentId, WorkerBinding>();

  private storePromise: Promise<TowerStore> | undefined;
  private reminderMode: "none" | "full" | "exit" = "none";
  private turnsSinceFullReminder = 0;

  constructor() {
    watch(
      () => this.context?.state.get(KimiTowerModeField)?.active ?? false,
      (active) => {
        const wasActive = this.modeHost.value.active;
        if (active && !wasActive) {
          this.reminderMode = "full";
          this.turnsSinceFullReminder = 0;
        }
        this.modeHost.value = { ...this.modeHost.value, active };
        if (active && !wasActive) {
          void this.refreshStatus();
        }
      },
      { immediate: true, flush: "sync" },
    );
  }

  async executeSlashCommand(args?: string): Promise<void> {
    const arg = args?.trim() ?? "";
    const lower = arg.toLowerCase();
    if (lower === "off") {
      this.exit();
      this.context?.pending.push(NoticeMessage.create({ text: "Tower mode deactivated" }));
      return;
    }
    if (lower === "status") {
      await this.queue?.hooks.validateSubmit.run(undefined, () => undefined);
      void this.refreshStatus();
      await this.queue?.submit({
        message: UserMessage.create({
          content: [TextBlock.create({ text: "Show the current tower status using TowerStatus." })],
        }),
      });
      return;
    }
    if (lower === "teardown") {
      await this.queue?.submit({
        message: UserMessage.create({
          content: [
            TextBlock.create({
              text: "Tear down the tower session and clean up any active worktrees.",
            }),
          ],
        }),
      });
      return;
    }
    if (arg.length === 0 || lower === "on") {
      await this.enter();
      this.context?.pending.push(NoticeMessage.create({ text: "Tower mode activated" }));
      return;
    }
    await this.enter(arg);
    this.context?.pending.push(
      NoticeMessage.create({ text: `Tower mode activated on base '${arg}'` }),
    );
  }

  readonly isActive: ComputedRef<boolean> = computed(() => this.modeHost.value.active);

  async getStore(): Promise<TowerStore> {
    if (!this.storePromise) {
      const cwd = this.cwdService?.cwd ?? process.cwd();
      this.storePromise = TowerStore.open(cwd);
    }
    return this.storePromise;
  }

  private setModeActive(active: boolean): void {
    if (this.context) {
      this.context.state.set(KimiTowerModeField, { active });
    } else {
      this.modeHost.value = { ...this.modeHost.value, active };
    }
  }

  async enter(base?: string): Promise<TowerModeState> {
    if (this.swarm.isActive.value) this.swarm.exit();
    this.reminderMode = "full";
    this.turnsSinceFullReminder = 0;
    this.setModeActive(true);
    if (base) {
      const store = await this.getStore();
      await store.init({ base, sessionId: this.sessionId });
    }
    await this.refreshStatus();
    return this.modeHost.value;
  }

  exit(): TowerModeState {
    if (!this.isActive.value) return this.modeHost.value;
    this.reminderMode = "exit";
    this.setModeActive(false);
    return this.modeHost.value;
  }

  async refreshStatus(): Promise<void> {
    const store = await this.getStore();
    const state = store.readState();
    this.modeHost.value = {
      active: this.isActive.value,
      base: state?.base,
      initialized: state !== undefined,
      missionCount: state?.missions.length ?? 0,
      activeWorkers: state?.roster.agents.filter((a) => !a.diedAt && this.isAgentBusy(a.agentId)).length ?? 0,
      unreadInbox: state ? store.countUnreadInbox(state, "tower") : 0,
    };
  }

  async readStatus(): Promise<string> {
    const store = await this.getStore();
    return store.readStatus("tower", this.isActive.value, 20, (aid) => this.workerStatus(aid));
  }

  async teardown(
    options: { readonly force?: boolean; readonly dryRun?: boolean } = {},
  ): Promise<string> {
    const store = await this.getStore();
    return store.teardown(options, (aid) => this.isAgentBusy(aid));
  }

  async getRepoRoot(): Promise<string> {
    return (await this.getStore()).repoRoot;
  }

  getWorkerBinding(agentId: KimiSubagentId): WorkerBinding | undefined {
    return this.workerBindings.get(agentId);
  }

  consumeTurnReminder(): string | undefined {
    let reminderText: string | undefined;
    if (this.isActive.value) {
      if (this.reminderMode === "full" || this.turnsSinceFullReminder >= 5) {
        reminderText = TOWER_MODE_FULL_REMINDER;
        this.reminderMode = "none";
        this.turnsSinceFullReminder = 0;
      } else if (this.turnsSinceFullReminder >= 2) {
        reminderText = TOWER_MODE_SPARSE_REMINDER;
      }
      this.turnsSinceFullReminder += 1;
    } else if (this.reminderMode === "exit") {
      reminderText = TOWER_MODE_EXIT_REMINDER;
      this.reminderMode = "none";
    }
    return reminderText;
  }

  isAgentBusy(agentId: KimiSubagentId): boolean {
    const scope = this.subagents.agentScope(agentId);
    return scope?.getOptional(AgentLoop)?.isRunning.value === true;
  }

  workerStatus(agentId: KimiSubagentId): "idle" | "busy" | "unknown" {
    const snap = this.subagents.snapshot(agentId);
    if (!snap) return "unknown";
    if (snap.phase === "running" || snap.phase === "spawning" || snap.phase === "queued") {
      return this.isAgentBusy(agentId) ? "busy" : "idle";
    }
    return "idle";
  }

  getCallerIdentity(agentId?: KimiSubagentId): {
    readonly name: string;
    readonly isTower: boolean;
    readonly kind: "tower" | "worker" | "reviewer";
    readonly missionId?: string;
    readonly reviewTarget?: string;
  } {
    if (!agentId) return { name: "tower", isTower: true, kind: "tower" };
    const binding = this.workerBindings.get(agentId);
    if (!binding) return { name: "tower", isTower: true, kind: "tower" };
    return {
      name: binding.name,
      isTower: false,
      kind: binding.kind,
      missionId: binding.missionId,
      reviewTarget: binding.reviewTarget,
    };
  }

  async spawnRosterAgent(input: {
    readonly name: string;
    readonly kind: "worker" | "reviewer";
    readonly missionId?: string;
    readonly reviewTarget?: string;
    readonly model?: string;
    readonly instructions?: string;
    readonly parentToolCallId: ToolCallId;
  }): Promise<string> {
    const store = await this.getStore();
    const agentId = generateSubagentId();
    const prepared = await store.prepareWorkerSpawn({
      name: input.name,
      kind: input.kind,
      missionId: input.missionId,
      reviewTarget: input.reviewTarget,
      sessionId: this.sessionId,
      agentId,
    });

    const briefing = buildTowerBriefing({
      name: input.name,
      kind: input.kind,
      branch: prepared.branch,
      worktreePath: prepared.worktreePath,
      mission: prepared.mission,
      reviewMission: prepared.reviewMission,
      priorReviews: prepared.priorReviews,
      instructions: input.instructions,
    });

    this.workerBindings.set(agentId, {
      name: input.name,
      kind: input.kind,
      missionId: prepared.mission?.id,
      reviewTarget: input.reviewTarget,
      worktree: prepared.worktreePath,
      branch: prepared.branch,
    });

    const handle = await this.subagents.launch({
      agentId,
      prompt: briefing,
      description:
        input.kind === "worker"
          ? `Tower worker ${input.name} (${input.missionId})`
          : `Tower reviewer ${input.name} (${input.reviewTarget})`,
      profileName: TOWER_WORKER_PROFILE,
      runInBackground: true,
      model: input.model,
      parentToolCallId: input.parentToolCallId,
      cwdOverride: prepared.worktreePath ?? store.repoRoot,
    });

    void handle.completion.then((outcome) => {
      void store.markRosterAgentEnded(handle.agentId, outcome.status, outcome.error);
      void this.refreshStatus();
    });

    await this.refreshStatus();
    return [
      `Spawned tower ${input.kind} "${input.name}"`,
      `agent_id: ${handle.agentId}`,
      `task_id: ${handle.taskId ?? handle.agentId}`,
      `branch: ${prepared.branch}`,
      ...(prepared.worktreePath ? [`worktree: ${prepared.worktreePath}`] : []),
    ].join("\n");
  }

  async notifyRecipient(recipientName: string, from: string, subject: string): Promise<"steered" | "idle" | "tower"> {
    if (recipientName === "tower") {
      this.wakeTower(from, subject);
      await this.refreshStatus();
      return "tower";
    }
    if (recipientName === "all") {
      this.wakeTower(from, subject);
      for (const [agentId] of this.workerBindings) {
        this.steerWorker(agentId, from, subject);
      }
      return "steered";
    }
    for (const [agentId, binding] of this.workerBindings) {
      if (binding.name === recipientName && this.steerWorker(agentId, from, subject)) {
        return "steered";
      }
    }
    return "idle";
  }

  private wakeTower(from: string, subject: string): void {
    if (!this.context) return;
    this.context.pending.push(
      UserMessage.create({
        content: [
          TextBlock.create({
            text: `[tower inbox] message from ${from} (${subject}) — inspect with TowerInbox if needed.`,
          }),
        ],
        triggersStep: false,
      }),
    );
  }

  private steerWorker(agentId: KimiSubagentId, from: string, subject: string): boolean {
    const scope = this.subagents.agentScope(agentId);
    const loop = scope?.getOptional(AgentLoop);
    const context = scope?.getOptional(Context);
    if (!loop?.isRunning.value || !context) return false;
    context.pending.push(
      UserMessage.create({
        content: [
          TextBlock.create({
            text: `[tower inbox] new message from ${from} (${subject}) — read it now with TowerInbox`,
          }),
        ],
        triggersStep: false,
      }),
    );
    return true;
  }
}

function buildTowerBriefing(input: {
  readonly name: string;
  readonly kind: "worker" | "reviewer";
  readonly branch: string;
  readonly worktreePath?: string;
  readonly mission?: {
    readonly id: string;
    readonly title: string;
    readonly kind: string;
    readonly scope: readonly string[];
    readonly context?: string;
    readonly tasks: readonly { readonly text: string; readonly done: boolean }[];
  };
  readonly reviewMission?: {
    readonly id: string;
    readonly title: string;
    readonly scope: readonly string[];
    readonly context?: string;
    readonly tasks: readonly { readonly text: string }[];
  };
  readonly priorReviews: readonly { readonly round: number; readonly reviewer: string; readonly status: string; readonly merge: string }[];
  readonly instructions?: string;
}): string {
  const lines = [
    `You are "${input.name}" (${input.kind}) in a tower workspace.`,
    `Branch: ${input.branch}`,
  ];
  if (input.worktreePath) lines.push(`Assigned worktree: ${input.worktreePath}`);
  if (input.mission) {
    lines.push(
      `Mission: ${input.mission.id} (${input.mission.kind}) — ${input.mission.title}`,
      `Allowed scope: ${input.mission.scope.join(", ")}`,
      "Tasks:",
      ...input.mission.tasks.map((t) => `- [${t.done ? "x" : " "}] ${t.text}`),
    );
    if (input.mission.context) lines.push("", "Context:", input.mission.context);
    lines.push(
      "",
      "Check off tasks via TowerMission(task_done=...), commit your work in your worktree, and finish with TowerComplete(report=...).",
    );
  } else if (input.reviewMission) {
    lines.push(
      `Reviewing mission: ${input.reviewMission.id} — ${input.reviewMission.title}`,
      `Mission scope: ${input.reviewMission.scope.join(", ")}`,
      "Tasks:",
      ...input.reviewMission.tasks.map((t) => `- ${t.text}`),
    );
    if (input.reviewMission.context) lines.push("", "Context:", input.reviewMission.context);
    lines.push("", "Inspect the branch diff and submit your verdict via TowerReview.");
  }
  if (input.priorReviews.length > 0) {
    lines.push(
      "",
      "Prior reviews:",
      ...input.priorReviews.map(
        (r) => `- Round ${String(r.round)} by ${r.reviewer}: ${r.status} (${r.merge})`,
      ),
    );
  }
  if (input.instructions) lines.push("", "Additional instructions:", input.instructions);
  return lines.join("\n");
}
