import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject, type Scope } from "@harness/di";
import { generateSubagentId, KimiSubagentService } from "@harness/kimi-subagent";
import { KimiSwarmService } from "@harness/kimi-swarm";
import {
  MessageMeta,
  TextBlock,
  UserMessage,
} from "@harness/llm";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { SyncedValueHost } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { effectScope, onScopeDispose, type EffectScope } from "reactivity";
import { checkMainTowerToolGuard, checkTowerWorkerToolGuard, towerGuardDenialResult } from "./guards.ts";
import {
  TOWER_MODE_EXIT_REMINDER,
  TOWER_MODE_FULL_REMINDER,
  TOWER_MODE_SPARSE_REMINDER,
  TOWER_WORKER_OVERLAY,
  TOWER_WORKER_PROFILE,
  TOWER_WORKER_TOOLS,
} from "./prompts.ts";
import { TowerStore } from "./store.ts";
import { registerTowerMainTools, registerTowerWorkerTools } from "./tools.ts";
import type { TowerModeState } from "./types.ts";

export class TowerSlashCommand extends BuiltinSlashCommand {
  override readonly name = "tower";
  override readonly description = "Manage tower multi-agent git-worktree orchestration mode";
  override readonly argumentHint = "[on|off|status|teardown|<base>]";
}

interface WorkerBinding {
  readonly name: string;
  readonly kind: "worker" | "reviewer";
  readonly missionId?: string;
  readonly reviewTarget?: string;
  readonly worktree?: string;
  readonly branch: string;
}

/** 会话级 Tower 服务：管理 /tower 模式、worktree 存储、13 个 Tower 工具以及 worker 生命周期。 */
export class KimiTowerService {
  readonly sessionId: string;
  readonly modeHost = new SyncedValueHost<TowerModeState>({
    active: false,
    initialized: false,
    missionCount: 0,
    activeWorkers: 0,
    unreadInbox: 0,
  });

  private readonly sessionManager = optionalInject(SessionManager);
  private readonly subagents = inject(KimiSubagentService);

  private get sessionScope(): Scope | undefined {
    return this.sessionManager?.get(this.sessionId);
  }
  private readonly swarm = inject(KimiSwarmService);
  private readonly catalog = inject(SessionCatalog);
  private readonly slashCommands = inject(SlashCommandRegistry);
  private readonly workerBindings = new Map<string, WorkerBinding>();
  private readonly mountedLoops = new WeakSet<AgentLoop>();

  private storePromise: Promise<TowerStore> | undefined;
  private toolScope: EffectScope | undefined;
  private activeValue = false;
  private reminderMode: "none" | "full" | "exit" = "none";
  private turnsSinceFullReminder = 0;

  constructor(sessionId: string) {
    this.sessionId = sessionId;

    this.subagents.profiles.register({
      name: TOWER_WORKER_PROFILE,
      description:
        "Tower worker/reviewer agent — executes one tower mission in its own git worktree (or reviews one branch), coordinating only through Tower* tools. Spawned via the TowerSpawn tool.",
      whenToUse:
        "Use this agent for non-trivial software engineering work that may require reading files, editing code, running commands, and returning a compact but technically complete summary to the parent agent.",
      tools: TOWER_WORKER_TOOLS,
      pinnedAutoPermission: true,
      roleInstructions: TOWER_WORKER_OVERLAY,
    });

    onScopeDispose(
      this.swarm.onEnter(() => {
        if (this.activeValue) this.exit();
      }),
    );

    this.subagents.hooks.beforeRun.use(asyncGuardSync(this));
    this.subagents.hooks.setupSubagent.use((ctx, next) => {
      this.setupWorkerScope(ctx.scope, ctx.agentId);
      next();
    });

    const command = new TowerSlashCommand();
    command.execute = (args?: string) => {
      const arg = args?.trim() ?? "";
      const lower = arg.toLowerCase();
      if (lower === "off") {
        this.exit();
        return;
      }
      if (lower === "status") {
        void this.refreshStatus();
        return;
      }
      if (lower === "teardown") {
        return;
      }
      if (arg.length === 0 || lower === "on") {
        void this.enter();
        return;
      }
      void this.enter(arg);
    };

    this.slashCommands.hooks.collect.use((_, next) => {
      const isKimi = this.catalog.get(this.sessionId)?.presetId === "kimi-coding-agent";
      return isKimi ? [...next(), command] : next();
    });

    onScopeDispose(() => {
      this.toolScope?.stop();
    });
  }

  get isActive(): boolean {
    return this.activeValue;
  }

  async getStore(): Promise<TowerStore> {
    if (!this.storePromise) {
      const cwd = this.sessionScope?.getOptional(CwdService)?.cwd ?? process.cwd();
      this.storePromise = TowerStore.open(cwd);
    }
    return this.storePromise;
  }

  async enter(base?: string): Promise<TowerModeState> {
    if (this.swarm.isActive) this.swarm.exit();
    this.activeValue = true;
    this.reminderMode = "full";
    this.turnsSinceFullReminder = 0;
    this.syncMainTools();
    if (base) {
      const store = await this.getStore();
      await store.init({ base, sessionId: this.sessionId });
    }
    await this.refreshStatus();
    return this.modeHost.value;
  }

  exit(): TowerModeState {
    if (!this.activeValue) return this.modeHost.value;
    this.activeValue = false;
    this.reminderMode = "exit";
    this.syncMainTools();
    this.modeHost.value = { ...this.modeHost.value, active: false };
    return this.modeHost.value;
  }

  async refreshStatus(): Promise<void> {
    const store = await this.getStore();
    const state = store.readState();
    this.modeHost.value = {
      active: this.activeValue,
      base: state?.base,
      initialized: state !== undefined,
      missionCount: state?.missions.length ?? 0,
      activeWorkers: state?.roster.agents.filter((a) => !a.diedAt && this.isAgentBusy(a.agentId)).length ?? 0,
      unreadInbox: state ? store.countUnreadInbox(state, "tower") : 0,
    };
  }

  mountAgentHooks(): void {
    const loop = this.sessionScope?.getOptional(AgentLoop);
    const context = this.sessionScope?.getOptional(Context);
    const toolCall = this.sessionScope?.getOptional(ToolCallService);
    if (!loop || !context || !toolCall || this.mountedLoops.has(loop)) return;
    this.mountedLoops.add(loop);

    this.syncMainTools();

    loop.hooks.transformContext.use(async (input, next) => {
      const payload = await next(input);
      let reminderText: string | undefined;
      if (this.activeValue) {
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

      if (!reminderText) return payload;
      const reminder = UserMessage.create({
        content: [TextBlock.create({ text: `<system-reminder>\n${reminderText}\n</system-reminder>` })],
        meta: new MessageMeta().set(SupplementaryField, true),
      });
      context.pending.push(reminder);
      return { ...payload, messages: [...payload.messages, reminder] };
    });

    toolCall.hooks.execute.use(async (input, next) => {
      if (this.activeValue) {
        const store = await this.getStore();
        const denial = checkMainTowerToolGuard(input.call, store.repoRoot);
        if (denial !== undefined) {
          return towerGuardDenialResult(input.call, denial);
        }
      }
      return next();
    });
  }

  private syncMainTools(): void {
    this.toolScope?.stop();
    this.toolScope = undefined;
    if (!this.activeValue) return;
    const toolCall = this.sessionScope?.getOptional(ToolCallService);
    if (!toolCall) return;
    const scope = effectScope();
    scope.run(() => {
      registerTowerMainTools(this, toolCall);
    });
    this.toolScope = scope;
  }

  isAgentBusy(agentId: string): boolean {
    const scope = this.subagents.agentScope(agentId);
    return scope?.getOptional(AgentLoop)?.isRunning === true;
  }

  workerStatus(agentId: string): "idle" | "busy" | "unknown" {
    const snap = this.subagents.snapshot(agentId);
    if (!snap) return "unknown";
    if (snap.phase === "running" || snap.phase === "spawning" || snap.phase === "queued") {
      return this.isAgentBusy(agentId) ? "busy" : "idle";
    }
    return "idle";
  }

  checkBeforeSubagentRun(input: {
    readonly kind: "spawn" | "resume";
    readonly agentId?: string;
    readonly runInBackground: boolean;
  }): string | undefined {
    if (!this.activeValue || input.kind !== "resume" || !input.agentId) return undefined;
    const binding = this.workerBindings.get(input.agentId);
    if (!binding) return undefined;
    if (!input.runInBackground) {
      return `Cannot foreground-resume tower roster agent "${binding.name}" while tower mode is active; pass run_in_background=true.`;
    }
    return undefined;
  }

  getCallerIdentity(agentId?: string): {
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
    readonly parentToolCallId: string;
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
    const context = this.sessionScope?.getOptional(Context);
    if (!context) return;
    context.pending.push(
      UserMessage.create({
        content: [
          TextBlock.create({
            text: `[tower inbox] message from ${from} (${subject}) — inspect with TowerInbox if needed.`,
          }),
        ],
        meta: new MessageMeta().set(SupplementaryField, true),
      }),
    );
  }

  private steerWorker(agentId: string, from: string, subject: string): boolean {
    const scope = this.subagents.agentScope(agentId);
    const loop = scope?.getOptional(AgentLoop);
    const context = scope?.getOptional(Context);
    if (!loop?.isRunning || !context) return false;
    context.pending.push(
      UserMessage.create({
        content: [
          TextBlock.create({
            text: `[tower inbox] new message from ${from} (${subject}) — read it now with TowerInbox`,
          }),
        ],
        meta: new MessageMeta().set(SupplementaryField, true),
      }),
    );
    return true;
  }

  private setupWorkerScope(scope: Scope, agentId: string): void {
    const toolCall = scope.getOptional(ToolCallService);
    if (!toolCall) return;
    const binding = this.workerBindings.get(agentId);
    if (!binding) return;

    registerTowerWorkerTools(this, toolCall, agentId);
    toolCall.hooks.execute.use(async (input, next) => {
      const store = await this.getStore();
      const denial = checkTowerWorkerToolGuard({
        call: input.call,
        repoRoot: store.repoRoot,
        assignedWorktree: binding.worktree,
        kind: binding.kind,
      });
      if (denial !== undefined) {
        return towerGuardDenialResult(input.call, denial);
      }
      return next();
    });
  }
}

function asyncGuardSync(tower: KimiTowerService) {
  return (
    input: { readonly kind: "spawn" | "resume"; readonly agentId?: string; readonly runInBackground: boolean },
    next: () => string | undefined,
  ): string | undefined => tower.checkBeforeSubagentRun(input) ?? next();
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
