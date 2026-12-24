import { randomBytes } from "node:crypto";
import { isInFlightDraft } from "@harness/agent-loop";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { ChatTranscriptService } from "@harness/chat-transcript";
import type { ChatMessagesPage } from "@harness/chat-transcript/types";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { CurrentScope, inject, onServiceInit, optionalInject, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  generateTaskId,
  KimiTaskRegistry,
  type KimiTask,
  type KimiTaskInfo,
} from "@harness/kimi-tools";
import {
  AssistantMessage,
  extractText,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  UserMessage,
  type MessageId,
  type ToolCallId,
} from "@harness/llm";
import type { ModelId } from "@harness/model";
import {
  ModelSelectionService,
  ReasoningField,
  type ModelOptionValue,
} from "@harness/model-selection";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { SessionOriginField } from "@harness/session-digest/types";
import { SessionManager } from "@harness/session-manager";
import type { SessionId } from "@harness/session-manager/types";
import { SyncedValueHost } from "@harness/state-sync";
import { SubagentOrigin, SubagentService } from "@harness/subagent";
import { NestedToolCaller, ToolCallService } from "@harness/tool-call";
import { ExtensibleFields } from "@harness/variants";
import { effectScope, onScopeDispose, watch } from "reactivity";
import { DEFAULT_PROFILE_NAME, KimiAgentProfileRegistry } from "./profiles.ts";
import {
  KimiSubagentMetaField,
  type KimiAgentProfile,
  type KimiSecondaryModelConfig,
  type KimiSubagentId,
  type KimiSubagentPhase,
  type KimiSubagentRunHandle,
  type KimiSubagentRunOptions,
  type KimiSubagentRunOutcome,
  type KimiSubagentServiceOptions,
  type KimiSubagentSnapshot,
  type KimiSubagentStopReason,
  type KimiSubagentToolCallSummary,
  type KimiTaskSummary,
} from "./types.ts";

const DEFAULT_SUBAGENT_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const AGENT_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const TAIL_PREVIEW_CHARS = 1_200;
const SYNC_THROTTLE_MS = 80;

export interface KimiSubagentSetupContext {
  readonly scope: CurrentScope;
  readonly agentId: KimiSubagentId;
  readonly profile: KimiAgentProfile;
  readonly cwd: string;
}

export interface KimiSubagentStartContext {
  readonly scope: Scope;
  readonly agentId: KimiSubagentId;
  readonly profile: KimiAgentProfile;
  readonly cwd: string;
}

export interface KimiSubagentRunGuardInput {
  readonly kind: "spawn" | "resume";
  readonly agentId?: KimiSubagentId;
  readonly profileName?: string;
  readonly runInBackground: boolean;
}

// Extensible: other features (such as Tower) hook into subagent lifecycle and profile setup.
export interface KimiSubagentHooks {
  readonly setupSubagent: HookSlot<KimiSubagentSetupContext, void>;
  readonly onStart: HookSlot<KimiSubagentStartContext, Promise<void> | void>;
  readonly beforeRun: HookSlot<KimiSubagentRunGuardInput, string | undefined>;
}

interface ActiveSubagentRun {
  readonly agentId: KimiSubagentId;
  readonly childSessionId: SessionId;
  readonly controller: AbortController;
  readonly initialToolCount: number;
  readonly toolCallId?: ToolCallId;
  readonly task?: KimiTask;
  readonly onReady?: () => void;
  readyNotified: boolean;
  detachCallback?: () => void;
  detached: boolean;
  stoppedReason?: string;
  timedOut: boolean;
  partialText: string;
  currentMessageId?: MessageId;
  stepText: string;
  thinkingText: string;
  ongoingTools: Map<ToolCallId, KimiSubagentToolCallSummary>;
  finishedTools: KimiSubagentToolCallSummary[];
  latestToolOutputTail?: string;
}

export function generateSubagentId(): KimiSubagentId {
  let suffix = "";
  for (const byte of randomBytes(8)) suffix += AGENT_ID_ALPHABET[byte % AGENT_ID_ALPHABET.length];
  return brand<KimiSubagentId>(`agent-${suffix}`);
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
    for (const key of ["path", "command", "pattern", "query", "url"]) {
      if (typeof parsed[key] === "string") return parsed[key];
    }
  } catch {
    return undefined;
  }
  return undefined;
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
      ? { agentId: info.agentId, profileName: info.profileName, model: info.model }
      : { command: info.command, pid: info.pid, exitCode: info.exitCode }),
    outputPreview: preview.length > 0 ? preview : undefined,
  };
}

function mapStopReason(
  error: unknown,
  timedOut: boolean,
  userCancelled: boolean,
  stoppedByCaller: boolean,
): KimiSubagentStopReason {
  if (timedOut) return "timed_out";
  if (userCancelled) return "cancelled";
  if (stoppedByCaller) return "stopped";
  if (error !== undefined) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/max.?tokens|length limit/i.test(msg)) return "max_tokens";
    if (/filter|safety|moderation/i.test(msg)) return "filtered";
    if (/429|5\d\d|provider|overloaded|auth|connection|timeout/i.test(msg)) {
      return "provider_error";
    }
    return "error";
  }
  return "completed";
}

function formatThinkingEffort(reasoning: ModelOptionValue | undefined): string | undefined {
  if (reasoning === undefined || reasoning === false) return undefined;
  if (reasoning === true) return "high";
  return String(reasoning);
}

export class KimiSubagentService {
  readonly sessionId = brand<SessionId>(
    optionalInject(SessionDigestService)?.id ?? inject(CurrentScope).id,
  );
  readonly profiles = new KimiAgentProfileRegistry();
  readonly hooks: KimiSubagentHooks = {
    setupSubagent: new HookSlot(),
    onStart: new HookSlot(),
    beforeRun: new HookSlot(),
  };

  readonly agentsHost = new SyncedValueHost<Record<string, KimiSubagentSnapshot>>({});
  readonly tasksHost = new SyncedValueHost<KimiTaskSummary[]>([]);

  private readonly subagents = inject(SubagentService);
  private readonly sessionManager = inject(SessionManager);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly cwdService = optionalInject(CwdService);
  private readonly modelSelection = optionalInject(ModelSelectionService);
  private readonly taskRegistry = optionalInject(KimiTaskRegistry);

  private readonly snapshots = new Map<KimiSubagentId, KimiSubagentSnapshot>();
  private readonly activeRuns = new Map<KimiSubagentId, ActiveSubagentRun>();
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private syncDirty = false;
  private taskRefreshTimer: ReturnType<typeof setTimeout> | undefined;

  setupSubagent(ctx: KimiSubagentSetupContext): void {
    this.hooks.setupSubagent.run(ctx);
  }

  constructor(private options: KimiSubagentServiceOptions = {}) {

    onServiceInit(() => {
      for (const session of this.sessionManager.sessions.values()) {
        if (session.parentId !== this.sessionId) continue;
        const digest = this.digestStore?.digests.get(session.id);
        const origin = digest?.get(SessionOriginField);
        const meta = digest?.get(KimiSubagentMetaField);
        if (!(origin instanceof SubagentOrigin) || meta === undefined) continue;
        const agentId = brand<KimiSubagentId>(origin.name);
        this.snapshots.set(agentId, {
          agentId,
          parentAgentId: this.sessionId,
          contextId: session.id,
          profileName: meta.profileName,
          description: origin.description ?? "",
          prompt: "",
          parentToolCallId: meta.parentToolCallId,
          swarmIndex: meta.swarmIndex,
          swarmItem: meta.swarmItem,
          detached: false,
          thinkingEffort: meta.thinkingEffort,
          phase: "completed",
          toolCount: 0,
          ongoingToolCalls: [],
          finishedToolCalls: [],
          startedAt: Date.now(),
        });
      }
      this.flushAgentsHost();

      if (this.taskRegistry) {
        const refresh = () => {
          this.tasksHost.value = this.taskRegistry!.all().map(toTaskSummary);
        };
        refresh();
        const unsub = this.taskRegistry.onChange(() => {
          if (this.taskRefreshTimer !== undefined) return;
          this.taskRefreshTimer = setTimeout(() => {
            this.taskRefreshTimer = undefined;
            refresh();
          }, SYNC_THROTTLE_MS);
        });
        onScopeDispose(unsub);
      }
    });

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

  get secondaryModels(): readonly KimiSecondaryModelConfig[] {
    return this.options.secondaryModels ?? [];
  }

  get exposesModelChoice(): boolean {
    return this.secondaryModels.length > 1;
  }

  snapshot(agentId: KimiSubagentId): KimiSubagentSnapshot | undefined {
    return this.snapshots.get(agentId);
  }

  allSnapshots(): readonly KimiSubagentSnapshot[] {
    return [...this.snapshots.values()];
  }

  resolveModelSelection(requestedAlias?: string): {
    readonly model: string;
    readonly reasoning?: ModelOptionValue;
    readonly thinkingEffort?: string;
  } {
    const parentReasoning = this.modelSelection?.modelScope
      ?.getOptional(ExtensibleFields)
      ?.get(ReasoningField);

    if (requestedAlias !== undefined && requestedAlias.length > 0) {
      if (this.secondaryModels.length === 0) {
        throw new Error(
          `Cannot select subagent model "${requestedAlias}" because no secondary models are configured; subagents inherit the parent model.`,
        );
      }
      const found = this.secondaryModels.find((m) => m.alias === requestedAlias);
      if (!found) {
        const available = this.secondaryModels.map((m) => m.alias).join(", ");
        throw new Error(
          `Unknown subagent model "${requestedAlias}". Available models: ${available}`,
        );
      }
      const reasoning = found.reasoning ?? parentReasoning;
      return {
        model: found.model,
        reasoning,
        thinkingEffort: formatThinkingEffort(reasoning),
      };
    }

    if (this.options.defaultSecondaryModel) {
      const found = this.secondaryModels.find(
        (m) => m.alias === this.options.defaultSecondaryModel,
      );
      if (found) {
        const reasoning = found.reasoning ?? parentReasoning;
        return {
          model: found.model,
          reasoning,
          thinkingEffort: formatThinkingEffort(reasoning),
        };
      }
    }

    return {
      model: this.modelSelection?.current ?? "",
      reasoning: parentReasoning,
      thinkingEffort: formatThinkingEffort(parentReasoning),
    };
  }

  async launch(
    options: KimiSubagentRunOptions & { readonly registerTask?: boolean },
  ): Promise<KimiSubagentRunHandle> {
    options.signal?.throwIfAborted();
    const isResume = options.resumeAgentId !== undefined && options.resumeAgentId.trim().length > 0;
    const resumeId = isResume ? brand<KimiSubagentId>(options.resumeAgentId!.trim()) : undefined;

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

    const parentCwd = options.cwdOverride ?? this.cwdService?.cwd ?? process.cwd();
    let agentId: KimiSubagentId;
    let childSessionId: SessionId;
    let profileName: string;
    let modelDisplay: string | undefined;
    let thinkingEffort: string | undefined;

    if (resumeId !== undefined) {
      if (this.activeRuns.has(resumeId)) {
        throw new Error(
          `Agent instance "${resumeId}" is already running and cannot run concurrently`,
        );
      }
      const existing = this.subagents.get(resumeId);
      const existingSnapshot = this.snapshots.get(resumeId);
      const meta = existing ? this.digestStore?.digests.get(existing.id)?.get(KimiSubagentMetaField) : undefined;
      if (!existing || (!existingSnapshot && !meta)) {
        throw new Error(`Agent instance "${resumeId}" does not exist`);
      }
      const childScope = this.sessionManager.sessions.get(brand<SessionId>(existing.id))?.scope;
      if (childScope?.getOptional(ChatControlService)?.isRunning.value) {
        throw new Error(
          `Agent instance "${resumeId}" is already running and cannot run concurrently`,
        );
      }
      agentId = resumeId;
      childSessionId = brand<SessionId>(existing.id);
      profileName = existingSnapshot?.profileName ?? meta!.profileName;
      modelDisplay =
        existingSnapshot?.model ??
        childScope?.getOptional(ModelSelectionService)?.current ??
        undefined;
      thinkingEffort = existingSnapshot?.thinkingEffort ?? meta?.thinkingEffort;
    } else {
      const requestedProfile = options.profileName?.trim() || DEFAULT_PROFILE_NAME;
      const profile = this.profiles.get(requestedProfile);
      if (!profile) {
        throw new Error(`Unknown subagent type "${requestedProfile}"`);
      }
      agentId = options.agentId ?? generateSubagentId();
      profileName = profile.name;
      const resolvedModel = this.resolveModelSelection(options.model);
      modelDisplay = resolvedModel.model || undefined;
      thinkingEffort = resolvedModel.thinkingEffort;

      const created = await this.subagents.create({
        name: agentId,
        description: options.description,
        modelId: modelDisplay !== undefined ? brand<ModelId>(modelDisplay) : undefined,
        reasoning: resolvedModel.reasoning,
      });
      childSessionId = brand<SessionId>(created.id);

      this.digestStore?.get(childSessionId)?.set(KimiSubagentMetaField, {
        profileName,
        parentToolCallId: options.parentToolCallId,
        swarmIndex: options.swarmIndex,
        swarmItem: options.swarmItem,
        cwdOverride: options.cwdOverride,
        thinkingEffort,
      });
    }

    const childScope = this.sessionManager.sessions.get(childSessionId)?.scope;
    if (!childScope) {
      throw new Error(`Subagent session "${childSessionId}" is not available`);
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
    if (registerTask && this.taskRegistry && taskId !== undefined) {
      task = this.taskRegistry.register({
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

    const initialToolCount = this.snapshots.get(agentId)?.toolCount ?? 0;
    const activeRun: ActiveSubagentRun = {
      agentId,
      childSessionId,
      controller: runController,
      initialToolCount,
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
    };
    this.activeRuns.set(agentId, activeRun);

    const startedAt = Date.now();
    this.upsertSnapshot(
      {
        agentId,
        parentAgentId: this.sessionId,
        contextId: childSessionId,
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
        toolCount: initialToolCount,
        ongoingToolCalls: [],
        finishedToolCalls: this.snapshots.get(agentId)?.finishedToolCalls ?? [],
        startedAt: this.snapshots.get(agentId)?.startedAt ?? startedAt,
      },
      true,
    );

    const completion = this.executeSubagentTurn({
      scope: childScope,
      activeRun,
      profile,
      cwd: parentCwd,
      prompt: options.prompt,
      isResume: resumeId !== undefined,
      externalSignal: options.signal,
      timeoutMs,
    });

    const detach = () => {
      if (activeRun.detached) return;
      activeRun.detached = true;
      detached = true;
      activeRun.task?.detach();
      const prev = this.snapshots.get(agentId);
      if (prev) this.upsertSnapshot({ ...prev, detached: true }, true);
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

  detach(target: { readonly toolCallId?: ToolCallId; readonly agentId?: KimiSubagentId } = {}): number {
    let count = 0;
    for (const active of this.activeRuns.values()) {
      if (active.detached) continue;
      if (target.agentId !== undefined && active.agentId !== target.agentId) continue;
      if (target.toolCallId !== undefined && active.toolCallId !== target.toolCallId) continue;
      active.detached = true;
      active.task?.detach();
      const prev = this.snapshots.get(active.agentId);
      if (prev) this.upsertSnapshot({ ...prev, detached: true }, true);
      active.detachCallback?.();
      count += 1;
    }
    return count;
  }

  agentScope(agentId: KimiSubagentId): Scope | undefined {
    const id = this.subagents.get(agentId)?.id;
    return id ? this.sessionManager.sessions.get(id)?.scope : undefined;
  }

  stop(agentId: KimiSubagentId, reason = "Stopped by user"): boolean {
    const active = this.activeRuns.get(agentId);
    if (!active) return false;
    active.stoppedReason = reason;
    active.controller.abort(reason);
    this.sessionManager.sessions.get(active.childSessionId)?.scope.getOptional(ChatControlService)?.abort();
    return true;
  }

  async stopTask(taskId: string, reason?: string): Promise<boolean> {
    const task = this.taskRegistry?.task(taskId);
    if (!task) return false;
    await task.stop(reason ?? "Stopped by user");
    return true;
  }

  async loadMessages(
    agentId: KimiSubagentId,
    options?: { readonly before?: number; readonly limit?: number },
  ): Promise<ChatMessagesPage> {
    const transcript = this.agentScope(agentId)?.getOptional(ChatTranscriptService);
    if (!transcript)
      return { revision: 0, startIndex: 0, entries: [], nextBefore: null, hasMore: false };
    return transcript.loadMessages(options);
  }

  async sendMessage(agentId: KimiSubagentId, text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const scope = this.agentScope(agentId);
    const context = scope?.getOptional(Context);
    const chatControl = scope?.getOptional(ChatControlService);
    if (!context || !chatControl) return false;
    if (chatControl.isRunning.value) {
      context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: trimmed })] }));
      return true;
    }
    const snapshot = this.snapshots.get(agentId);
    void this.launch({
      resumeAgentId: agentId,
      prompt: trimmed,
      description: snapshot?.description ?? agentId,
      runInBackground: true,
      registerTask: false,
    }).catch(() => {});
    return true;
  }

  private async executeSubagentTurn(input: {
    readonly scope: Scope;
    readonly activeRun: ActiveSubagentRun;
    readonly profile: KimiAgentProfile;
    readonly cwd: string;
    readonly prompt: string;
    readonly isResume: boolean;
    readonly externalSignal?: AbortSignal;
    readonly timeoutMs: number;
  }): Promise<KimiSubagentRunOutcome> {
    const { scope, activeRun, profile, cwd, prompt, isResume, externalSignal, timeoutMs } = input;
    const subContext = scope.get(Context);
    const chatControl = scope.get(ChatControlService);
    const childTasks = scope.getOptional(KimiTaskRegistry);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const onExternalAbort = (): void => {
      if (activeRun.detached) return;
      if (activeRun.stoppedReason === undefined) {
        const reason = externalSignal?.reason;
        activeRun.stoppedReason =
          reason instanceof Error
            ? reason.message
            : reason !== undefined
              ? String(reason)
              : "Aborted by caller";
      }
      activeRun.controller.abort(externalSignal?.reason ?? "Aborted by caller");
      chatControl.abort();
    };
    const onRunAbort = (): void => {
      chatControl.abort();
    };
    if (activeRun.controller.signal.aborted) {
      onRunAbort();
    } else {
      activeRun.controller.signal.addEventListener("abort", onRunAbort, { once: true });
    }
    if (externalSignal && !activeRun.detached) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    if (timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        activeRun.timedOut = true;
        activeRun.stoppedReason = "Timed out";
        activeRun.controller.abort("Timed out");
        chatControl.abort();
      }, timeoutMs);
      timeoutHandle.unref?.();
    }

    if (!activeRun.controller.signal.aborted) {
      await this.hooks.onStart.run(
        { scope, agentId: activeRun.agentId, profile, cwd },
        async () => {},
      );
    }

    // Kimi Code only injects profile promptPrefix (e.g. <git-context>) on spawn, never on resume.
    let promptPrefix = "";
    if (!isResume && profile.promptPrefix && !activeRun.controller.signal.aborted) {
      try {
        promptPrefix = await profile.promptPrefix(cwd);
      } catch {
        promptPrefix = "";
      }
    }
    const effectivePrompt = promptPrefix.length > 0 ? `${promptPrefix}\n\n${prompt}` : prompt;

    const progressWatcher = this.watchTranscriptProgress(scope, activeRun);
    let reply = "";
    let caughtError: unknown;
    try {
      while (!activeRun.controller.signal.aborted && (activeRun.detached || !externalSignal?.aborted)) {
        reply = await this.subagents.send(
          { id: activeRun.childSessionId, name: activeRun.agentId },
          effectivePrompt,
          activeRun.controller.signal,
        );
        const runningTasks = childTasks?.running() ?? [];
        if (runningTasks.length === 0) break;
        await waitForChildTasks(runningTasks, activeRun.controller.signal);
        if (!chatControl.isRunning.value && subContext.pending.length === 0) break;
      }
    } catch (error) {
      if (!activeRun.controller.signal.aborted) {
        caughtError = error;
      }
    } finally {
      progressWatcher.stop();
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener("abort", onExternalAbort);
      activeRun.controller.signal.removeEventListener("abort", onRunAbort);
      if (activeRun.controller.signal.aborted && childTasks && childTasks.running().length > 0) {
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
    const stoppedByCaller =
      activeRun.stoppedReason !== undefined || activeRun.controller.signal.aborted;
    const stopReason = mapStopReason(
      caughtError,
      activeRun.timedOut,
      userCancelled,
      stoppedByCaller,
    );

    const partial = activeRun.partialText || activeRun.stepText;
    const hasFailed = caughtError !== undefined || stopReason !== "completed";
    const resultText = hasFailed ? partial : reply || partial;
    const errorText = hasFailed
      ? caughtError instanceof Error
        ? caughtError.message
        : caughtError !== undefined
          ? String(caughtError)
          : (activeRun.stoppedReason ?? `Subagent stopped (${stopReason})`)
      : undefined;

    if (resultText.length > 0) activeRun.task?.append(resultText);
    if (hasFailed) {
      const taskStatus = activeRun.timedOut
        ? "timed_out"
        : stopReason === "cancelled" || stopReason === "stopped"
          ? "killed"
          : "failed";
      activeRun.task?.finish({ status: taskStatus, stopReason: errorText });
    } else {
      activeRun.task?.finish({ status: "completed" });
    }

    const finalPhase: KimiSubagentPhase = hasFailed
      ? stopReason === "cancelled"
        ? "cancelled"
        : "failed"
      : "completed";
    const prev = this.snapshots.get(activeRun.agentId);
    if (prev) {
      this.upsertSnapshot(
        {
          ...prev,
          phase: finalPhase,
          detached: activeRun.detached,
          ongoingToolCalls: [],
          finishedToolCalls: [...activeRun.finishedTools],
          toolCount: activeRun.initialToolCount + activeRun.finishedTools.length,
          ...(resultText.length > 0 ? { resultText } : {}),
          ...(errorText !== undefined ? { error: errorText } : {}),
          stopReason,
          endedAt: Date.now(),
        },
        true,
      );
    }
    this.activeRuns.delete(activeRun.agentId);

    return {
      agentId: activeRun.agentId,
      profileName: profile.name,
      status: !hasFailed ? "completed" : finalPhase === "cancelled" ? "aborted" : "failed",
      stopReason,
      result: resultText,
      ...(errorText !== undefined ? { error: errorText } : {}),
      taskId: activeRun.task?.taskId,
    };
  }

  private watchTranscriptProgress(scope: Scope, activeRun: ActiveSubagentRun): { stop(): void } {
    const context = scope.get(Context);
    const toolCall = scope.getOptional(ToolCallService);
    const effect = effectScope();
    const onAbort = () => effect.stop();
    activeRun.controller.signal.addEventListener("abort", onAbort, { once: true });

    const draft = () =>
      context.pending.find(
        (message): message is AssistantMessage =>
          message instanceof AssistantMessage && isInFlightDraft(message),
      );

    // The streaming reply lives in pending until committed; recompute tails from the newest reply.
    const refresh = (): void => {
      const head = draft() ?? (context.head instanceof AssistantMessage ? context.head : undefined);
      if (head === undefined) return;
      if (activeRun.currentMessageId !== head.id) {
        activeRun.currentMessageId = head.id;
        activeRun.stepText = "";
        activeRun.thinkingText = "";
      }
      const text = extractText(head.content);
      const thinking = head.content
        .filter((block): block is ThinkingBlock => block instanceof ThinkingBlock)
        .map((block) => block.thinking)
        .join("");
      activeRun.stepText = text;
      activeRun.thinkingText = thinking;
      if (text.trim().length > 0) activeRun.partialText = text;
      if (!activeRun.readyNotified) {
        const active =
          text.length > 0 ||
          thinking.length > 0 ||
          head.content.some((block) => block instanceof ToolCallBlock);
        if (active) {
          activeRun.readyNotified = true;
          activeRun.onReady?.();
        }
      }
      this.syncActiveRun(activeRun, false);
    };

    effect.run(() => {
      watch(() => [draft(), context.head] as const, refresh, { flush: "sync" });
    });

    if (toolCall) {
      effect.run(() => {
        toolCall.hooks.streamOutput.use(({ callId, delta }, next) => {
          activeRun.latestToolOutputTail = tailSlice(
            (activeRun.latestToolOutputTail ?? "") + delta,
            600,
          );
          const ongoing = activeRun.ongoingTools.get(callId);
          if (ongoing) {
            activeRun.ongoingTools.set(callId, {
              ...ongoing,
              outputTail: tailSlice((ongoing.outputTail ?? "") + delta, 400),
            });
          }
          this.syncActiveRun(activeRun, false);
          return next();
        });
        toolCall.hooks.execute.use(async (input, next) => {
          if (input.caller instanceof NestedToolCaller) return next(input);
          // The execute hook is the single source of truth for tool lifecycle.
          const id = input.call.id;
          const startedAt = Date.now();
          activeRun.ongoingTools.set(id, {
            id,
            name: input.call.name,
            target: extractToolTarget(input.call.arguments),
            status: "running",
            startedAt,
          });
          this.syncActiveRun(activeRun, false);
          const recordToolEnd = (isError: boolean): void => {
            const prev = activeRun.ongoingTools.get(id);
            activeRun.ongoingTools.delete(id);
            activeRun.finishedTools.push({
              id,
              name: input.call.name,
              target: prev?.target,
              status: isError ? "error" : "ok",
              outputTail: prev?.outputTail,
              startedAt: prev?.startedAt ?? startedAt,
              endedAt: Date.now(),
            });
            this.syncActiveRun(activeRun, true);
          };
          try {
            const result = await next(input);
            recordToolEnd(Boolean(result.isError));
            return result;
          } catch (error) {
            recordToolEnd(true);
            throw error;
          }
        });
      });
    }

    return {
      stop: () => {
        activeRun.controller.signal.removeEventListener("abort", onAbort);
        effect.stop();
      },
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
      toolCount: active.initialToolCount + active.ongoingTools.size + active.finishedTools.length,
      ...(active.thinkingText.length > 0
        ? { latestThinkingTail: tailSlice(active.thinkingText, 600) }
        : {}),
      ...(active.stepText.length > 0 || active.partialText.length > 0
        ? { latestTextTail: tailSlice(active.stepText || active.partialText, 600) }
        : {}),
      ...(active.latestToolOutputTail !== undefined
        ? { latestToolOutputTail: active.latestToolOutputTail }
        : {}),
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
}

async function waitForChildTasks(tasks: readonly KimiTask[], signal: AbortSignal): Promise<void> {
  if (signal.aborted || tasks.length === 0) return;
  await new Promise<void>((resolve) => {
    const onAbort = () => resolve();
    signal.addEventListener("abort", onAbort, { once: true });
    void Promise.all(tasks.map((t) => t.done)).then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}
