import { randomBytes } from "node:crypto";
import { AgentLoop, SupplementaryField, type LoopStopReason } from "@harness/agent-loop";
import type { ChatMessagesPage } from "@harness/chat-session/types";
import { Context, type ContextOptions } from "@harness/context";
import { useContextSize } from "@harness/context-size";
import { CwdService } from "@harness/cwd";
import {
  createDescriptor,
  CurrentScope,
  inject,
  optionalInject,
  useServices,
  type Scope,
} from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  KimiCompactionService,
  KimiWireJournal,
  useKimiCompaction,
} from "@harness/kimi-compaction";
import { KimiTodoService } from "@harness/kimi-todo";
import {
  generateTaskId,
  KimiTaskRegistry,
  useAskUserQuestionTool,
  useBashTool,
  useEditTool,
  useFetchUrlTool,
  useGlobTool,
  useGrepTool,
  useKimiToolResults,
  useReadMediaFileTool,
  useReadTool,
  useSkillTool,
  useTaskTools,
  useTodoListTool,
  useWebSearchTool,
  useWriteTool,
  type KimiTask,
  type KimiTaskInfo,
} from "@harness/kimi-tools";
import {
  AssistantMessage,
  extractText,
  Message,
  MessageMeta,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type LlmUsage,
} from "@harness/llm";
import { useMcp } from "@harness/mcp";
import { ModelSelectionService } from "@harness/model-selection";
import { SessionManager } from "@harness/session-manager";
import { SkillsService } from "@harness/skills";
import { SqliteService } from "@harness/sqlite";
import { SyncedValueHost } from "@harness/state-sync";
import { ToolCallService, useToolCall } from "@harness/tool-call";
import { onScopeDispose } from "reactivity";
import {
  DEFAULT_PROFILE_NAME,
  isToolAllowedForProfile,
  KimiAgentProfileRegistry,
} from "./profiles.ts";
import {
  FORK_CONTEXT_NOTICE,
  FORK_EXPERIMENTAL_UNAVAILABLE,
  FORK_WITH_MODEL_UNAVAILABLE,
  FORK_WITH_RESUME_UNAVAILABLE,
  FORK_WITH_TYPE_UNAVAILABLE,
  SUBAGENT_BACKGROUND_TASK_NOTICE,
} from "./prompts.ts";
import type {
  KimiAgentProfile,
  KimiSecondaryModelConfig,
  KimiSubagentPhase,
  KimiSubagentPromptContext,
  KimiSubagentRunHandle,
  KimiSubagentRunOptions,
  KimiSubagentRunOutcome,
  KimiSubagentServiceOptions,
  KimiSubagentSnapshot,
  KimiSubagentStopReason,
  KimiSubagentToolCallSummary,
  KimiSubagentUsage,
  KimiTaskSummary,
} from "./types.ts";

const DEFAULT_SUBAGENT_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const KILL_GRACE_PERIOD_MS = 5_000;
const AGENT_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const TAIL_PREVIEW_CHARS = 1_200;
const SYNC_THROTTLE_MS = 80;
const PROMPT_SECTION_ID = "kimi-subagent:prompt";

interface PersistedSubagentRow {
  readonly session_id: string;
  readonly agent_id: string;
  readonly parent_agent_id: string;
  readonly context_id: string;
  readonly profile_name: string;
  readonly description: string;
  readonly prompt: string;
  readonly parent_tool_call_id: string | null;
  readonly swarm_index: number | null;
  readonly swarm_item: string | null;
  readonly task_id: string | null;
  readonly detached: number;
  readonly model: string | null;
  readonly thinking_effort: string | null;
  readonly phase: string;
  readonly tool_count: number;
  readonly result_text: string | null;
  readonly error: string | null;
  readonly stop_reason: string | null;
  readonly usage_json: string | null;
  readonly started_at: number;
  readonly ended_at: number | null;
}

export interface KimiSubagentSetupContext {
  readonly scope: Scope;
  readonly agentId: string;
  readonly profile: KimiAgentProfile;
  readonly cwd: string;
}

export interface KimiSubagentRunGuardInput {
  readonly kind: "spawn" | "resume";
  readonly agentId?: string;
  readonly profileName?: string;
  readonly runInBackground: boolean;
}

// Extensible: other features (such as Tower) hook into subagent lifecycle and profile setup.
export interface KimiSubagentHooks {
  readonly setupSubagent: HookSlot<KimiSubagentSetupContext, void>;
  readonly beforeRun: HookSlot<KimiSubagentRunGuardInput, string | undefined>;
}

interface ActiveSubagentRun {
  readonly agentId: string;
  readonly controller: AbortController;
  readonly toolCallId?: string;
  readonly task?: KimiTask;
  readonly onReady?: () => void;
  readyNotified: boolean;
  detachCallback?: () => void;
  detached: boolean;
  stoppedReason?: string;
  timedOut: boolean;
  partialText: string;
  stepText: string;
  thinkingText: string;
  ongoingTools: Map<string, KimiSubagentToolCallSummary>;
  finishedTools: KimiSubagentToolCallSummary[];
  usage: KimiSubagentUsage;
  latestToolOutputTail?: string;
}

const TOOL_INSTALLERS: ReadonlyArray<readonly [string, () => void]> = [
  ["Read", useReadTool],
  ["Write", useWriteTool],
  ["Edit", useEditTool],
  ["Grep", useGrepTool],
  ["Glob", useGlobTool],
  ["Bash", useBashTool],
  ["ReadMediaFile", useReadMediaFileTool],
  ["TodoList", useTodoListTool],
  ["Skill", useSkillTool],
  ["WebSearch", useWebSearchTool],
  ["FetchURL", useFetchUrlTool],
  ["AskUserQuestion", useAskUserQuestionTool],
];

const TASK_CONTROL_TOOLS = new Set(["TaskList", "TaskOutput", "TaskStop", "WaitFor"]);

export function generateSubagentId(): string {
  let suffix = "";
  for (const byte of randomBytes(8)) suffix += AGENT_ID_ALPHABET[byte % AGENT_ID_ALPHABET.length];
  return `agent-${suffix}`;
}

export function resolveSubagentTimeoutMs(): number {
  const raw = process.env["KIMI_SUBAGENT_TIMEOUT_MS"];
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_SUBAGENT_TIMEOUT_MS;
}

export function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b429\b|rate[_\s-]?limit|too many requests/i.test(message);
}

function tailSlice(text: string, maxChars = TAIL_PREVIEW_CHARS): string {
  return text.length <= maxChars ? text : text.slice(-maxChars);
}

function extractToolTarget(rawArgs: string): string | undefined {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (typeof parsed["path"] === "string") return parsed["path"];
    if (typeof parsed["command"] === "string") return parsed["command"];
    if (typeof parsed["pattern"] === "string") return parsed["pattern"];
    if (typeof parsed["query"] === "string") return parsed["query"];
    if (typeof parsed["url"] === "string") return parsed["url"];
  } catch {
    return undefined;
  }
  return undefined;
}

function defaultRenderSystemPrompt(ctx: KimiSubagentPromptContext): string {
  const parts = [`You are Kimi Code CLI, running in \`${ctx.cwd}\`.`];
  if (ctx.roleAdditional) parts.push(ctx.roleAdditional);
  return parts.join("\n\n");
}

function sanitizeForkedPending(context: Context): void {
  const answered = new Set<string>();
  for (const msg of context.pending) {
    if (msg instanceof ToolResultMessage) answered.add(msg.toolCallId);
  }
  const replacements: Message[] = [];
  for (const msg of context.pending) {
    if (msg instanceof AssistantMessage) {
      for (const block of msg.content) {
        if (block instanceof ToolCallBlock && !answered.has(block.id)) {
          answered.add(block.id);
          replacements.push(
            ToolResultMessage.create({
              toolCallId: block.id,
              toolName: block.name,
              content: [TextBlock.create({ text: "Context forked to subagent." })],
              isError: false,
            }),
          );
        }
      }
    }
  }
  if (replacements.length > 0) {
    context.pending.push(...replacements);
  }
}

function toTaskSummary(task: KimiTask): KimiTaskSummary {
  const info: KimiTaskInfo = task.info();
  const preview = tailSlice(task.text(), 800);
  return {
    taskId: info.taskId,
    kind: info.kind,
    description: info.description,
    status: info.status,
    detached: info.detached,
    startedAt: info.startedAt,
    endedAt: info.endedAt,
    stopReason: info.stopReason,
    parentToolCallId: info.parentToolCallId,
    ...(info.kind === "agent"
      ? {
          agentId: info.agentId,
          profileName: info.profileName,
          model: info.model,
        }
      : {
          command: info.command,
          pid: info.pid,
          exitCode: info.exitCode,
        }),
    outputPreview: preview.length > 0 ? preview : undefined,
  };
}

function mapStopReason(
  loopStop: LoopStopReason | undefined,
  error: unknown,
  timedOut: boolean,
  userCancelled: boolean,
  stoppedByCaller: boolean,
): KimiSubagentStopReason {
  if (timedOut) return "timed_out";
  if (userCancelled) return "cancelled";
  if (stoppedByCaller) return "stopped";
  if (loopStop === "max_tokens") return "max_tokens";
  if (loopStop === "aborted") return "stopped";
  if (error !== undefined) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/filter|safety|moderation/i.test(msg)) return "filtered";
    if (/429|5\d\d|provider|overloaded|auth|connection|timeout/i.test(msg)) {
      return "provider_error";
    }
    return "error";
  }
  return "completed";
}

function rowToSnapshot(row: PersistedSubagentRow): KimiSubagentSnapshot {
  const phase = (row.phase as KimiSubagentPhase);
  const wasActive = phase === "queued" || phase === "spawning" || phase === "running";
  return {
    agentId: row.agent_id,
    parentAgentId: row.parent_agent_id,
    contextId: row.context_id,
    profileName: row.profile_name,
    description: row.description,
    prompt: row.prompt,
    parentToolCallId: row.parent_tool_call_id ?? undefined,
    swarmIndex: row.swarm_index ?? undefined,
    swarmItem: row.swarm_item ?? undefined,
    taskId: row.task_id ?? undefined,
    detached: row.detached === 1,
    model: row.model ?? undefined,
    thinkingEffort: row.thinking_effort ?? undefined,
    phase: wasActive ? "cancelled" : phase,
    toolCount: row.tool_count,
    ongoingToolCalls: [],
    finishedToolCalls: [],
    resultText: row.result_text ?? undefined,
    error: wasActive
      ? (row.error ?? "Session restarted before subagent completed.")
      : (row.error ?? undefined),
    stopReason: wasActive
      ? "cancelled"
      : ((row.stop_reason as KimiSubagentStopReason | null) ?? undefined),
    usage: row.usage_json !== null ? (JSON.parse(row.usage_json) as KimiSubagentUsage) : undefined,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? (wasActive ? Date.now() : undefined),
  };
}

/** 会话级子代理运行时服务：负责创建/恢复/后台化/终止子代理并向 UI 同步状态。 */
export class KimiSubagentService {
  readonly sessionId: string;
  readonly profiles = new KimiAgentProfileRegistry();
  readonly hooks: KimiSubagentHooks = {
    setupSubagent: new HookSlot<KimiSubagentSetupContext, void>(),
    beforeRun: new HookSlot<KimiSubagentRunGuardInput, string | undefined>(),
  };

  readonly agentsHost = new SyncedValueHost<Record<string, KimiSubagentSnapshot>>({});
  readonly tasksHost = new SyncedValueHost<KimiTaskSummary[]>([]);

  private readonly sqlite = inject(SqliteService);
  private readonly sessionManager = optionalInject(SessionManager);
  private readonly currentScope = inject(CurrentScope);
  private readonly parentSkills = optionalInject(SkillsService);

  private get sessionScope(): Scope | undefined {
    return this.sessionManager?.get(this.sessionId);
  }
  private readonly agentScopes = new Map<string, Scope>();
  private readonly snapshots = new Map<string, KimiSubagentSnapshot>();
  private readonly activeRuns = new Map<string, ActiveSubagentRun>();
  private readonly attachedTaskRegistries = new WeakSet<KimiTaskRegistry>();
  private options: KimiSubagentServiceOptions;
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private syncDirty = false;
  private taskRefreshTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(sessionId: string, options: KimiSubagentServiceOptions = {}) {
    this.sessionId = sessionId;
    this.options = options;

    this.sqlite.createTable(
      "kimi_subagents",
      "session_id TEXT NOT NULL, agent_id TEXT PRIMARY KEY, parent_agent_id TEXT NOT NULL, " +
        "context_id TEXT NOT NULL, profile_name TEXT NOT NULL, description TEXT NOT NULL, " +
        "prompt TEXT NOT NULL, parent_tool_call_id TEXT, swarm_index INTEGER, swarm_item TEXT, " +
        "task_id TEXT, detached INTEGER NOT NULL DEFAULT 0, model TEXT, thinking_effort TEXT, " +
        "phase TEXT NOT NULL, tool_count INTEGER NOT NULL DEFAULT 0, result_text TEXT, " +
        "error TEXT, stop_reason TEXT, usage_json TEXT, started_at INTEGER NOT NULL, ended_at INTEGER",
    );

    const rows = this.sqlite.read<PersistedSubagentRow>(
      "SELECT * FROM kimi_subagents WHERE session_id = ? ORDER BY started_at ASC",
      this.sessionId,
    );
    for (const row of rows) {
      const snapshot = rowToSnapshot(row);
      this.snapshots.set(snapshot.agentId, snapshot);
      if (snapshot.phase === "cancelled" && row.phase !== "cancelled") {
        this.persistSnapshot(snapshot);
      }
    }
    this.flushAgentsHost();

    onScopeDispose(() => {
      if (this.syncTimer !== undefined) clearTimeout(this.syncTimer);
      if (this.taskRefreshTimer !== undefined) clearTimeout(this.taskRefreshTimer);
      for (const active of this.activeRuns.values()) {
        active.controller.abort("Scope disposed");
      }
    });
  }

  configure(options: KimiSubagentServiceOptions): void {
    this.options = { ...this.options, ...options };
  }

  get enableFork(): boolean {
    return (
      this.options.enableFork === true ||
      process.env["KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK"] === "1" ||
      process.env["KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK"] === "true"
    );
  }

  get secondaryModels(): readonly KimiSecondaryModelConfig[] {
    return this.options.secondaryModels ?? [];
  }

  get exposesModelChoice(): boolean {
    return this.secondaryModels.length > 1;
  }

  snapshot(agentId: string): KimiSubagentSnapshot | undefined {
    return this.snapshots.get(agentId);
  }

  allSnapshots(): readonly KimiSubagentSnapshot[] {
    return [...this.snapshots.values()];
  }

  attachTaskRegistry(registry: KimiTaskRegistry): void {
    if (this.attachedTaskRegistries.has(registry)) return;
    this.attachedTaskRegistries.add(registry);
    const refresh = () => {
      this.tasksHost.value = registry.all().map(toTaskSummary);
    };
    refresh();
    const unsub = registry.onChange(() => {
      if (this.taskRefreshTimer !== undefined) return;
      this.taskRefreshTimer = setTimeout(() => {
        this.taskRefreshTimer = undefined;
        refresh();
      }, 80);
    });
    onScopeDispose(unsub);
  }

  checkForkCompatibility(input: {
    readonly subagentType?: string;
    readonly model?: string;
    readonly resume?: string;
  }): string | undefined {
    if (!this.enableFork) return FORK_EXPERIMENTAL_UNAVAILABLE;
    if (input.resume !== undefined && input.resume.trim().length > 0) {
      return FORK_WITH_RESUME_UNAVAILABLE;
    }
    if (input.subagentType !== undefined && input.subagentType.length > 0) {
      return FORK_WITH_TYPE_UNAVAILABLE;
    }
    if (input.model !== undefined && input.model.length > 0) {
      return FORK_WITH_MODEL_UNAVAILABLE;
    }
    return undefined;
  }

  resolveModelSelection(requestedAlias?: string): {
    readonly provider: string;
    readonly model: string;
    readonly reasoning?: boolean | string;
    readonly displayModel: string;
    readonly thinkingEffort?: string;
  } {
    const parentSelection = this.sessionScope?.getOptional(ModelSelectionService)?.current;
    if (requestedAlias) {
      const found = this.secondaryModels.find((m) => m.alias === requestedAlias);
      if (!found) {
        const available = this.secondaryModels.map((m) => m.alias).join(", ") || "none";
        throw new Error(`Unknown subagent model "${requestedAlias}". Available models: ${available}`);
      }
      return {
        provider: found.provider,
        model: found.model,
        reasoning: found.reasoning ?? parentSelection?.reasoning,
        displayModel: found.model,
        thinkingEffort: formatThinkingEffort(found.reasoning ?? parentSelection?.reasoning),
      };
    }
    if (this.options.defaultSecondaryModel) {
      const found = this.secondaryModels.find((m) => m.alias === this.options.defaultSecondaryModel);
      if (found) {
        return {
          provider: found.provider,
          model: found.model,
          reasoning: found.reasoning ?? parentSelection?.reasoning,
          displayModel: found.model,
          thinkingEffort: formatThinkingEffort(found.reasoning ?? parentSelection?.reasoning),
        };
      }
    }
    return {
      provider: parentSelection?.provider ?? "",
      model: parentSelection?.model ?? "",
      reasoning: parentSelection?.reasoning,
      displayModel: parentSelection?.model ?? "",
      thinkingEffort: formatThinkingEffort(parentSelection?.reasoning),
    };
  }

  async launch(
    options: KimiSubagentRunOptions & { readonly registerTask?: boolean },
  ): Promise<KimiSubagentRunHandle> {
    options.signal?.throwIfAborted();
    const isResume = options.resumeAgentId !== undefined && options.resumeAgentId.trim().length > 0;
    const resumeId = isResume ? options.resumeAgentId!.trim() : undefined;

    const guardError = this.hooks.beforeRun.run(
      {
        kind: isResume ? "resume" : "spawn",
        agentId: resumeId,
        profileName: options.profileName,
        runInBackground: options.runInBackground === true,
      },
      () => undefined,
    );
    if (guardError !== undefined) {
      throw new Error(guardError);
    }

    const parentContext = this.sessionScope?.getOptional(Context);
    const parentCwd = options.cwdOverride ?? this.sessionScope?.getOptional(CwdService)?.cwd ?? process.cwd();
    const parentTasks = this.sessionScope?.getOptional(KimiTaskRegistry);
    if (parentTasks) this.attachTaskRegistry(parentTasks);

    let agentId: string;
    let profileName: string;
    let contextId: string;
    let modelDisplay: string | undefined;
    let thinkingEffort: string | undefined;
    let scope: Scope;

    if (resumeId !== undefined) {
      if (this.activeRuns.has(resumeId)) {
        throw new Error(`Agent instance "${resumeId}" is already running and cannot run concurrently`);
      }
      const existingSnapshot = this.snapshots.get(resumeId);
      if (!existingSnapshot) {
        throw new Error(`Agent instance "${resumeId}" does not exist`);
      }
      agentId = resumeId;
      profileName = existingSnapshot.profileName;
      contextId = existingSnapshot.contextId;
      modelDisplay = existingSnapshot.model;
      thinkingEffort = existingSnapshot.thinkingEffort;
      scope = await this.ensureSubagentScope({
        agentId,
        contextId,
        profileName,
        cwd: parentCwd,
        fork: false,
        parentContext,
        modelAlias: undefined,
        persistedModel: existingSnapshot.model,
      });
    } else {
      const requestedProfile = options.profileName?.trim() || DEFAULT_PROFILE_NAME;
      const profile = this.profiles.get(requestedProfile);
      if (!profile) {
        throw new Error(`Unknown subagent type "${requestedProfile}"`);
      }
      agentId = options.agentId ?? generateSubagentId();
      profileName = profile.name;
      contextId = `${this.sessionId}:subagent:${agentId}`;
      const resolvedModel = this.resolveModelSelection(options.fork ? undefined : options.model);
      modelDisplay = resolvedModel.displayModel || undefined;
      thinkingEffort = resolvedModel.thinkingEffort;
      scope = await this.ensureSubagentScope({
        agentId,
        contextId,
        profileName,
        cwd: parentCwd,
        fork: options.fork === true,
        parentContext,
        modelAlias: options.fork ? undefined : options.model,
      });
    }

    const profile = this.profiles.get(profileName);
    if (!profile) throw new Error(`Profile "${profileName}" is not registered`);
    options.signal?.throwIfAborted();

    const registerTask = options.registerTask !== false;
    const taskId = registerTask ? (options.taskId ?? generateTaskId("Agent")) : undefined;
    const runController = new AbortController();
    const timeoutMs = options.timeoutMs ?? resolveSubagentTimeoutMs();

    let detached = options.runInBackground === true;
    let task: KimiTask | undefined;
    if (registerTask && parentTasks && taskId !== undefined) {
      task = parentTasks.register({
        kind: "agent",
        taskId,
        description: options.description,
        agentId,
        profileName,
        model: modelDisplay,
        detached,
        timeoutMs,
        parentToolCallId: options.parentToolCallId,
        terminate: (reason) => {
          this.stop(agentId, reason);
        },
      });
    }

    const activeRun: ActiveSubagentRun = {
      agentId,
      controller: runController,
      toolCallId: options.parentToolCallId,
      task,
      onReady: options.onReady,
      readyNotified: false,
      detached,
      timedOut: false,
      partialText: "",
      stepText: "",
      thinkingText: "",
      ongoingTools: new Map(),
      finishedTools: [],
      usage: { input: 0, output: 0 },
    };
    this.activeRuns.set(agentId, activeRun);

    const startedAt = Date.now();
    this.upsertSnapshot(
      {
        agentId,
        parentAgentId: "main",
        contextId,
        profileName,
        description: options.description,
        prompt: options.prompt,
        parentToolCallId: options.parentToolCallId,
        swarmIndex: options.swarmIndex,
        swarmItem: options.swarmItem,
        taskId,
        detached,
        model: modelDisplay,
        thinkingEffort,
        phase: "running",
        toolCount: this.snapshots.get(agentId)?.toolCount ?? 0,
        ongoingToolCalls: [],
        finishedToolCalls: this.snapshots.get(agentId)?.finishedToolCalls ?? [],
        startedAt: this.snapshots.get(agentId)?.startedAt ?? startedAt,
      },
      true,
    );

    const completion = this.executeSubagentTurn({
      scope,
      activeRun,
      profile,
      cwd: parentCwd,
      prompt: options.prompt,
      externalSignal: options.signal,
      timeoutMs,
    });

    const detach = () => {
      if (activeRun.detached) return;
      activeRun.detached = true;
      detached = true;
      activeRun.task?.detach();
      const prev = this.snapshots.get(agentId);
      if (prev) {
        this.upsertSnapshot({ ...prev, detached: true }, true);
      }
      activeRun.detachCallback?.();
    };

    return {
      agentId,
      profileName,
      taskId,
      model: modelDisplay,
      thinkingEffort,
      partialOutput: () => activeRun.partialText || activeRun.stepText,
      detach,
      onDetach: (callback) => {
        activeRun.detachCallback = callback;
        if (activeRun.detached) callback();
      },
      completion,
    };
  }

  /** 将指定 toolCallId 对应的运行中前台子代理转入后台；不传则转入全部运行中前台子代理。 */
  detach(target: { readonly toolCallId?: string; readonly agentId?: string } = {}): number {
    let count = 0;
    for (const active of this.activeRuns.values()) {
      if (active.detached) continue;
      if (target.agentId !== undefined && active.agentId !== target.agentId) continue;
      if (target.toolCallId !== undefined && active.toolCallId !== target.toolCallId) continue;
      active.detached = true;
      active.task?.detach();
      const prev = this.snapshots.get(active.agentId);
      if (prev) {
        this.upsertSnapshot({ ...prev, detached: true }, true);
      }
      active.detachCallback?.();
      count += 1;
    }
    return count;
  }

  agentScope(agentId: string): Scope | undefined {
    return this.agentScopes.get(agentId);
  }

  stop(agentId: string, reason = "Stopped by user"): boolean {
    const active = this.activeRuns.get(agentId);
    if (!active) return false;
    active.stoppedReason = reason;
    active.controller.abort(reason);
    const scope = this.agentScopes.get(agentId);
    scope?.getOptional(AgentLoop)?.abort();
    return true;
  }

  async loadMessages(
    agentId: string,
    options?: { readonly before?: number; readonly limit?: number },
  ): Promise<ChatMessagesPage> {
    const snapshot = this.snapshots.get(agentId);
    if (!snapshot) return { messages: [], nextBefore: null, hasMore: false };
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
    const scope = await this.ensureSubagentScope({
      agentId,
      contextId: snapshot.contextId,
      profileName: snapshot.profileName,
      cwd: this.sessionScope?.getOptional(CwdService)?.cwd ?? process.cwd(),
      fork: false,
      persistedModel: snapshot.model,
    });
    const context = scope.get(Context);
    const visible = (message: Message) => message.meta.get(SupplementaryField) !== true;
    const chunks: Message[][] = [];
    let count = 0;
    let nextBefore: number | null = null;
    let hasMore = false;

    const pending = context.pending.filter(visible);
    if (options?.before === undefined && pending.length > 0) {
      chunks.push(pending);
      count += pending.length;
    }
    for await (const batch of context.readBackward()) {
      if (options?.before !== undefined && batch.index >= options.before) continue;
      if (count >= limit) {
        hasMore = true;
        break;
      }
      const filtered = batch.messages.filter(visible);
      chunks.push(filtered);
      count += filtered.length;
      nextBefore = batch.index;
    }

    return {
      messages: chunks.reverse().flat().map((msg) => Message.serialize(msg)),
      nextBefore: hasMore ? nextBefore : null,
      hasMore,
    };
  }

  async sendMessage(agentId: string, text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const snapshot = this.snapshots.get(agentId);
    if (!snapshot) return false;
    const scope = await this.ensureSubagentScope({
      agentId,
      contextId: snapshot.contextId,
      profileName: snapshot.profileName,
      cwd: this.sessionScope?.getOptional(CwdService)?.cwd ?? process.cwd(),
      fork: false,
      persistedModel: snapshot.model,
    });
    const context = scope.get(Context);
    const loop = scope.get(AgentLoop);
    context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: trimmed })] }));
    if (loop.isRunning) {
      return true;
    }
    void this.launch({
      resumeAgentId: agentId,
      prompt: trimmed,
      description: snapshot.description,
      runInBackground: true,
      registerTask: false,
    }).catch(() => {});
    return true;
  }

  private async ensureSubagentScope(input: {
    readonly agentId: string;
    readonly contextId: string;
    readonly profileName: string;
    readonly cwd: string;
    readonly fork: boolean;
    readonly parentContext?: Context;
    readonly modelAlias?: string;
    readonly persistedModel?: string;
  }): Promise<Scope> {
    const existing = this.agentScopes.get(input.agentId);
    if (existing) return existing;

    const profile = this.profiles.get(input.profileName);
    if (!profile) {
      throw new Error(`Unknown subagent type "${input.profileName}"`);
    }

    const contextOptions: ContextOptions =
      input.fork && input.parentContext
        ? await input.parentContext.fork({ id: input.contextId })
        : { id: input.contextId };

    const modelSelection = this.resolveModelSelection(input.modelAlias);
    const effectiveModel = input.persistedModel ?? modelSelection.model;

    const scope = this.currentScope.createChild({ id: input.agentId });
    this.agentScopes.set(input.agentId, scope);
    scope.onDispose(() => {
      if (this.agentScopes.get(input.agentId) === scope) {
        this.agentScopes.delete(input.agentId);
      }
    });
    scope.provideAll([
      createDescriptor(Context, contextOptions),
      createDescriptor(CwdService, input.cwd),
      createDescriptor(ModelSelectionService, {
        provider: modelSelection.provider,
        model: effectiveModel,
        reasoning: modelSelection.reasoning,
      }),
      SkillsService,
      KimiTodoService,
      KimiTaskRegistry,
      KimiWireJournal,
      createDescriptor(KimiCompactionService),
      ToolCallService,
      AgentLoop,
    ]);

    scope.setup(() => {
      const childSkills = inject(SkillsService);
      if (this.parentSkills !== undefined) {
        const parentSkills = this.parentSkills;
        childSkills.hooks.roots.use(
          (targetCwd, next) => [...parentSkills.roots(targetCwd), ...next()],
          { after: childSkills.anchors.project },
        );
      }
      useContextSize();
      useToolCall();
      useKimiToolResults();
      const childTools = inject(ToolCallService);

      for (const [toolName, installer] of TOOL_INSTALLERS) {
        if (isToolAllowedForProfile(profile, toolName)) {
          installer();
        }
      }
      if ([...TASK_CONTROL_TOOLS].some((name) => isToolAllowedForProfile(profile, name))) {
        useTaskTools();
      }
      if (isToolAllowedForProfile(profile, "mcp__*")) {
        useMcp();
      }
      useKimiCompaction();

      this.hooks.setupSubagent.run({
        scope,
        agentId: input.agentId,
        profile,
        cwd: input.cwd,
      });

      const subContext = inject(Context);
      if (input.fork) {
        sanitizeForkedPending(subContext);
        subContext.pending.push(
          UserMessage.create({
            content: [TextBlock.create({ text: `<system-reminder>\n${FORK_CONTEXT_NOTICE}\n</system-reminder>` })],
            meta: new MessageMeta().set(SupplementaryField, true),
          }),
        );
      }

      const subLoop = inject(AgentLoop);
      let injectedSubagentNotice = false;
      subLoop.hooks.transformContext.use(async (payloadInput, next) => {
        const payload = await next(payloadInput);
        const messages = [...payload.messages];
        const injected: Message[] = [];
        const render = this.options.renderSystemPrompt ?? defaultRenderSystemPrompt;
        const promptText = render({
          cwd: input.cwd,
          roleAdditional: profile.roleInstructions,
          readOnly: profile.readOnly,
          skillActive: childTools.tools.some((t) => t.name === "Skill"),
          todoListActive: childTools.tools.some((t) => t.name === "TodoList"),
        });

        const previous = snapshotSystemPrompt(
          messages.filter((m): m is SystemMessage => m instanceof SystemMessage),
        ).find((m) => m.sectionId === PROMPT_SECTION_ID);
        if (previous === undefined || extractText(previous.content) !== promptText) {
          injected.push(
            SystemMessage.create({
              sectionId: PROMPT_SECTION_ID,
              content: [TextBlock.create({ text: promptText })],
              meta: new MessageMeta().set(SupplementaryField, true),
            }),
          );
        }

        if (
          !injectedSubagentNotice &&
          childTools.tools.some((t) => t.name === "WaitFor")
        ) {
          injectedSubagentNotice = true;
          injected.push(
            UserMessage.create({
              content: [
                TextBlock.create({
                  text: `<system-reminder>\n${SUBAGENT_BACKGROUND_TASK_NOTICE}\n</system-reminder>`,
                }),
              ],
              meta: new MessageMeta().set(SupplementaryField, true),
            }),
          );
        }

        if (injected.length === 0) return payload;
        subContext.pending.push(...injected);
        messages.push(...injected);
        return { ...payload, messages };
      });

      this.instrumentSubagentScope(input.agentId, subLoop, childTools);
    });

    return scope;
  }

  private instrumentSubagentScope(
    agentId: string,
    loop: AgentLoop,
    tools: ToolCallService,
  ): void {
    loop.hooks.transformContext.use(async (payloadInput, next) => {
      const active = this.activeRuns.get(agentId);
      if (active?.controller.signal.aborted) {
        throw new Error(active.stoppedReason ?? "Aborted by caller");
      }
      if (active && !active.readyNotified) {
        active.readyNotified = true;
        active.onReady?.();
      }
      return next(payloadInput);
    });

    loop.hooks.streamChunk.use((chunk, next) => {
      const active = this.activeRuns.get(agentId);
      if (active) {
        if (chunk.type === "text_delta" && typeof chunk.delta === "string") {
          active.stepText += chunk.delta;
          this.syncActiveRun(active, false);
        } else if (chunk.type === "thinking_delta" && typeof chunk.delta === "string") {
          active.thinkingText += chunk.delta;
          this.syncActiveRun(active, false);
        }
      }
      next();
    });

    loop.hooks.handleOutput.use(async (input, next) => {
      const active = this.activeRuns.get(agentId);
      if (active) {
        const text = extractText(input.response.message.content);
        if (text.trim().length > 0) active.partialText = text;
        active.stepText = "";
        const usage = input.response.usage as LlmUsage | undefined;
        if (usage) {
          active.usage = {
            input: active.usage.input + usage.inputTokens,
            output: active.usage.output + usage.outputTokens,
            cache_read:
              usage.cacheReadTokens !== undefined
                ? (active.usage.cache_read ?? 0) + usage.cacheReadTokens
                : active.usage.cache_read,
            cache_write:
              usage.cacheWriteTokens !== undefined
                ? (active.usage.cache_write ?? 0) + usage.cacheWriteTokens
                : active.usage.cache_write,
          };
        }
        this.syncActiveRun(active, false);
      }
      await next();
    });

    tools.hooks.streamOutput.use((chunk, next) => {
      const active = this.activeRuns.get(agentId);
      if (active) {
        active.latestToolOutputTail = tailSlice((active.latestToolOutputTail ?? "") + chunk.delta, 600);
        const ongoing = active.ongoingTools.get(chunk.callId);
        if (ongoing) {
          active.ongoingTools.set(chunk.callId, {
            ...ongoing,
            outputTail: tailSlice((ongoing.outputTail ?? "") + chunk.delta, 400),
          });
        }
        this.syncActiveRun(active, false);
      }
      next();
    });

    tools.hooks.execute.use(async (input, next) => {
      const active = this.activeRuns.get(agentId);
      const startedAt = Date.now();
      const target = extractToolTarget(input.call.arguments);
      if (active) {
        active.ongoingTools.set(input.call.id, {
          id: input.call.id,
          name: input.call.name,
          target,
          status: "running",
          startedAt,
        });
        this.syncActiveRun(active, true);
      }
      try {
        const result = await next();
        if (active) {
          const prev = active.ongoingTools.get(input.call.id);
          active.ongoingTools.delete(input.call.id);
          active.finishedTools.push({
            id: input.call.id,
            name: input.call.name,
            target,
            status: result.isError ? "error" : "ok",
            outputTail: prev?.outputTail,
            startedAt,
            endedAt: Date.now(),
          });
          this.syncActiveRun(active, true);
        }
        return result;
      } catch (error) {
        if (active) {
          active.ongoingTools.delete(input.call.id);
          active.finishedTools.push({
            id: input.call.id,
            name: input.call.name,
            target,
            status: "error",
            startedAt,
            endedAt: Date.now(),
          });
          this.syncActiveRun(active, true);
        }
        throw error;
      }
    });
  }

  private async executeSubagentTurn(input: {
    readonly scope: Scope;
    readonly activeRun: ActiveSubagentRun;
    readonly profile: KimiAgentProfile;
    readonly cwd: string;
    readonly prompt: string;
    readonly externalSignal?: AbortSignal;
    readonly timeoutMs: number;
  }): Promise<KimiSubagentRunOutcome> {
    const { scope, activeRun, profile, cwd, prompt, externalSignal, timeoutMs } = input;
    const subContext = scope.get(Context);
    const subLoop = scope.get(AgentLoop);
    const childTasks = scope.get(KimiTaskRegistry);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let graceHandle: ReturnType<typeof setTimeout> | undefined;
    const onExternalAbort = (): void => {
      if (activeRun.detached) return;
      if (activeRun.stoppedReason === undefined) {
        const reason = externalSignal?.reason;
        activeRun.stoppedReason =
          reason instanceof Error ? reason.message : reason !== undefined ? String(reason) : "Aborted by caller";
      }
      activeRun.controller.abort(externalSignal?.reason ?? "Aborted by caller");
      subLoop.abort();
    };
    if (externalSignal && !activeRun.detached) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    if (timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        activeRun.timedOut = true;
        activeRun.stoppedReason = "Timed out";
        activeRun.controller.abort("Timed out");
        subLoop.abort();
        graceHandle = setTimeout(() => {
          // Loop abort is non-blocking; subagent will settle once current step yields.
        }, KILL_GRACE_PERIOD_MS);
        graceHandle.unref?.();
      }, timeoutMs);
      timeoutHandle.unref?.();
    }

    let promptPrefix = "";
    if (profile.promptPrefix && !activeRun.controller.signal.aborted) {
      try {
        promptPrefix = await profile.promptPrefix(cwd);
      } catch {
        promptPrefix = "";
      }
    }
    const effectivePrompt = promptPrefix.length > 0 ? `${promptPrefix}\n\n${prompt}` : prompt;
    const userMessage = UserMessage.create({ content: [TextBlock.create({ text: effectivePrompt })] });

    // Avoid duplicating user message if sendMessage already pushed it.
    const lastPending = subContext.pending.at(-1);
    const alreadyPushed =
      lastPending instanceof UserMessage && extractText(lastPending.content).trim() === prompt.trim();
    if (!alreadyPushed) {
      subContext.pending.push(userMessage);
    }

    let loopStop: LoopStopReason | undefined;
    let caughtError: unknown;
    try {
      if (activeRun.controller.signal.aborted || (!activeRun.detached && externalSignal?.aborted)) {
        loopStop = "aborted";
      } else {
        loopStop = await subLoop.run();
      }
      if (loopStop === "completed" && childTasks.running().length > 0 && !activeRun.controller.signal.aborted) {
        await Promise.all(childTasks.running().map((t) => t.done));
      }
    } catch (error) {
      caughtError = error;
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (graceHandle !== undefined) clearTimeout(graceHandle);
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (activeRun.controller.signal.aborted && childTasks.running().length > 0) {
        for (const t of childTasks.running()) t.suppressNotification();
        await childTasks.stopAll("Parent subagent stopped");
      }
    }

    const reasonText = String(externalSignal?.reason ?? activeRun.stoppedReason ?? "");
    const reasonIsAbort =
      externalSignal?.reason instanceof Error && externalSignal.reason.name === "AbortError";
    const userCancelled =
      !activeRun.timedOut &&
      !activeRun.detached &&
      (activeRun.stoppedReason !== undefined ||
        reasonIsAbort ||
        /cancel|interrupt|user|abort|stop/i.test(reasonText));
    const stoppedByCaller = activeRun.stoppedReason !== undefined || activeRun.controller.signal.aborted;
    const stopReason = mapStopReason(
      loopStop,
      caughtError,
      activeRun.timedOut,
      userCancelled,
      stoppedByCaller && loopStop !== "completed",
    );

    const finalText = await extractFinalReplyText(subContext, userMessage.id);
    const partial = activeRun.partialText || activeRun.stepText;
    const hasFailed = caughtError !== undefined || stopReason !== "completed";

    if (hasFailed) {
      const errorText =
        caughtError instanceof Error
          ? caughtError.message
          : caughtError !== undefined
            ? String(caughtError)
            : activeRun.stoppedReason ?? `Subagent stopped (${stopReason})`;
      const taskStatus = activeRun.timedOut
        ? "timed_out"
        : stopReason === "cancelled" || stopReason === "stopped"
          ? "killed"
          : "failed";
      if (partial.length > 0) activeRun.task?.append(partial);
      activeRun.task?.finish({ status: taskStatus, stopReason: errorText });

      const finalPhase: KimiSubagentPhase = stopReason === "cancelled" ? "cancelled" : "failed";
      const prev = this.snapshots.get(activeRun.agentId);
      if (prev) {
        this.upsertSnapshot(
          {
            ...prev,
            phase: finalPhase,
            detached: activeRun.detached,
            ongoingToolCalls: [],
            finishedToolCalls: [...activeRun.finishedTools],
            toolCount: prev.toolCount + activeRun.finishedTools.length,
            ...(partial.length > 0 ? { resultText: partial } : {}),
            error: errorText,
            stopReason,
            usage: activeRun.usage,
            endedAt: Date.now(),
          },
          true,
        );
      }
      this.activeRuns.delete(activeRun.agentId);
      return {
        agentId: activeRun.agentId,
        profileName: profile.name,
        status: finalPhase === "cancelled" ? "aborted" : "failed",
        stopReason,
        result: partial,
        error: errorText,
        usage: activeRun.usage,
        taskId: activeRun.task?.taskId,
      };
    }

    const resultText = finalText || partial;
    if (resultText.length > 0) activeRun.task?.append(resultText);
    activeRun.task?.finish({ status: "completed" });

    const prev = this.snapshots.get(activeRun.agentId);
    if (prev) {
      this.upsertSnapshot(
        {
          ...prev,
          phase: "completed",
          detached: activeRun.detached,
          ongoingToolCalls: [],
          finishedToolCalls: [...activeRun.finishedTools],
          toolCount: prev.toolCount + activeRun.finishedTools.length,
          resultText,
          stopReason: "completed",
          usage: activeRun.usage,
          endedAt: Date.now(),
        },
        true,
      );
    }
    this.activeRuns.delete(activeRun.agentId);

    return {
      agentId: activeRun.agentId,
      profileName: profile.name,
      status: "completed",
      stopReason: "completed",
      result: resultText,
      usage: activeRun.usage,
      taskId: activeRun.task?.taskId,
    };
  }

  private syncActiveRun(active: ActiveSubagentRun, immediate: boolean): void {
    const prev = this.snapshots.get(active.agentId);
    if (!prev) return;
    const updated: KimiSubagentSnapshot = {
      ...prev,
      detached: active.detached,
      ongoingToolCalls: [...active.ongoingTools.values()],
      finishedToolCalls: [...active.finishedTools],
      toolCount: active.ongoingTools.size + active.finishedTools.length,
      ...(active.thinkingText.length > 0
        ? { latestThinkingTail: tailSlice(active.thinkingText, 600) }
        : {}),
      ...(active.stepText.length > 0 || active.partialText.length > 0
        ? { latestTextTail: tailSlice(active.stepText || active.partialText, 600) }
        : {}),
      ...(active.latestToolOutputTail !== undefined
        ? { latestToolOutputTail: active.latestToolOutputTail }
        : {}),
      usage: active.usage,
    };
    this.snapshots.set(active.agentId, updated);
    if (immediate) {
      this.flushAgentsHost();
    } else {
      this.scheduleAgentsSync();
    }
  }

  private upsertSnapshot(snapshot: KimiSubagentSnapshot, flushNow: boolean): void {
    this.snapshots.set(snapshot.agentId, snapshot);
    this.persistSnapshot(snapshot);
    if (flushNow) {
      this.flushAgentsHost();
    } else {
      this.scheduleAgentsSync();
    }
  }

  private scheduleAgentsSync(): void {
    this.syncDirty = true;
    if (this.syncTimer !== undefined) return;
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined;
      if (this.syncDirty) this.flushAgentsHost();
    }, SYNC_THROTTLE_MS);
  }

  private flushAgentsHost(): void {
    this.syncDirty = false;
    const record: Record<string, KimiSubagentSnapshot> = {};
    for (const [id, snapshot] of this.snapshots) {
      record[id] = snapshot;
    }
    this.agentsHost.value = record;
  }

  private persistSnapshot(s: KimiSubagentSnapshot): void {
    this.sqlite.write(() => [
      [
        `INSERT INTO kimi_subagents (
          session_id, agent_id, parent_agent_id, context_id, profile_name, description,
          prompt, parent_tool_call_id, swarm_index, swarm_item, task_id, detached,
          model, thinking_effort, phase, tool_count, result_text, error, stop_reason,
          usage_json, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET
          detached = excluded.detached,
          phase = excluded.phase,
          tool_count = excluded.tool_count,
          result_text = excluded.result_text,
          error = excluded.error,
          stop_reason = excluded.stop_reason,
          usage_json = excluded.usage_json,
          ended_at = excluded.ended_at`,
        this.sessionId,
        s.agentId,
        s.parentAgentId,
        s.contextId,
        s.profileName,
        s.description,
        s.prompt,
        s.parentToolCallId ?? null,
        s.swarmIndex ?? null,
        s.swarmItem ?? null,
        s.taskId ?? null,
        s.detached ? 1 : 0,
        s.model ?? null,
        s.thinkingEffort ?? null,
        s.phase,
        s.toolCount,
        s.resultText ?? null,
        s.error ?? null,
        s.stopReason ?? null,
        s.usage ? JSON.stringify(s.usage) : null,
        s.startedAt,
        s.endedAt ?? null,
      ],
    ]);
  }
}

async function extractFinalReplyText(context: Context, inputId: string): Promise<string> {
  let reply: string | undefined;
  const reachedInput = (messages: readonly Message[]): boolean => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]!;
      if (msg.id === inputId) return true;
      if (reply === undefined && msg instanceof AssistantMessage) {
        const text = extractText(msg.content);
        if (text.trim().length > 0) reply = text;
      }
    }
    return false;
  };
  if (reachedInput(context.pending)) return reply ?? "";
  for await (const { messages } of context.readBackward()) {
    if (reachedInput(messages)) return reply ?? "";
  }
  return reply ?? "";
}

function formatThinkingEffort(reasoning: boolean | string | undefined): string | undefined {
  if (reasoning === undefined || reasoning === false) return undefined;
  if (reasoning === true) return "high";
  return reasoning;
}
