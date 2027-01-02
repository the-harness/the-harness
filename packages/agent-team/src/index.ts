import { resolve } from "node:path";
import { StopField } from "@harness/agent-loop";
import {
  AgentPreset,
  AgentPresetRegistry,
  loadAgentPresetModule,
  sessionPresetField,
} from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import {
  AbortedErrorInfo,
  TextBlock,
  TextDeltaChunk,
  UserMessage,
  type Message,
} from "@harness/llm";
import { ModelUsageSource, type ModelId } from "@harness/model";
import {
  ModelSelectionService,
  SessionModelOptionsField,
  sessionModelIdField,
  type ModelOptionValue,
} from "@harness/model-selection";
import { ModelInput } from "@harness/model-input";
import { ModuleLoaderService } from "@harness/module-loader";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import {
  SessionOriginField,
  sessionCreatedAtField,
  sessionParentIdField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import { variant } from "@harness/variants";
import { onScopeDispose } from "reactivity";
import { buildBtwMessages, forkContextLosslessly } from "./fork.ts";
import {
  AgentTeamOrigin,
  type ModelOverride,
  type SpawnSessionOptions,
  type TeamEvent,
  type TeamMessage,
  type TeamModelInfo,
  type TeamSession,
  type TeamSessionStatus,
} from "./types.ts";

export {
  AgentTeamOrigin,
  type ModelOverride,
  type SpawnSessionOptions,
  type TeamEvent,
  type TeamMessage,
  type TeamModelInfo,
  type TeamSession,
  type TeamSessionStatus,
} from "./types.ts";

@variant("core:agent-team:btw-usage")
class BtwUsageSource extends ModelUsageSource {
  override get label(): string {
    return "AgentTeam btw";
  }
}

interface Waiter {
  readonly fromFilter?: ReadonlySet<string>;
  readonly resolve: (msg: TeamMessage | null) => void;
  readonly cleanup: () => void;
}

class MemberBox {
  readonly id: SessionId;
  readonly name: string;
  readonly inbox: TeamMessage[] = [];
  readonly waiters: Waiter[] = [];
  abortedReason?: string;

  constructor(id: SessionId, name: string) {
    this.id = id;
    this.name = name;
  }
}

function formatMessageData(data: unknown): string {
  if (typeof data === "string") return data;
  try {
    return JSON.stringify(data, null, 2) ?? String(data);
  } catch {
    return String(data);
  }
}

export class AgentTeamService {
  private readonly scope = inject(CurrentScope);
  private readonly sessionsManager = inject(SessionManager);
  private readonly archives = optionalInject(SessionArchiveService);
  private readonly runtimes = optionalInject(SessionRuntimeManager);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly presetRegistry = optionalInject(AgentPresetRegistry);
  private readonly moduleLoader = optionalInject(ModuleLoaderService);
  private readonly modelSelection = optionalInject(ModelSelectionService);
  private readonly identity = optionalInject(HarnessIdentityService);
  private readonly cwd = optionalInject(CwdService);
  private readonly sessionId =
    optionalInject(SessionDigestService)?.id ?? brand<SessionId>(this.scope.id);

  private _teamRootId: SessionId = this.sessionId;
  private _sessionName = "coordinator";
  private readonly _members = new Map<string, MemberBox>();
  private readonly _events: TeamEvent[] = [];
  private disposed = false;

  get teamRootId(): SessionId {
    return this._teamRootId;
  }

  get sessionName(): string {
    return this._sessionName;
  }

  get events(): readonly TeamEvent[] {
    return this.rootService._events;
  }

  private get rootService(): AgentTeamService {
    if (this._teamRootId === this.sessionId) return this;
    const rootScope = this.runtimes?.scopeOf(this._teamRootId);
    if (!rootScope || rootScope.isDisposed) return this;
    return rootScope.getOptional(AgentTeamService) ?? this;
  }

  constructor() {
    onServiceInit(async () => {
      const origin = (await this.digestStore?.load(this.sessionId))?.get(SessionOriginField);
      if (origin instanceof AgentTeamOrigin) {
        this._teamRootId = brand<SessionId>(origin.teamRootId);
        this._sessionName = origin.name;
      } else {
        this._teamRootId = this.sessionId;
        this._sessionName = "coordinator";
        this.ensureMemberBox(this.sessionId, "coordinator");
        await this.rehydrateMembers();
      }
    });

    onScopeDispose(() => {
      this.disposed = true;
      const box = this.rootService._members.get(this._sessionName);
      if (!box) return;
      for (const waiter of [...box.waiters]) {
        waiter.cleanup();
        waiter.resolve(null);
      }
    });
  }

  private async rehydrateMembers(): Promise<void> {
    const digestStore = this.digestStore;
    if (!digestStore) return;
    const visited = new Set<SessionId>([this.sessionId]);
    const queue: SessionId[] = [this.sessionId];
    while (queue.length > 0 && !this.disposed) {
      const parentId = queue.shift()!;
      const childIds = await digestStore.findByField(sessionParentIdField, parentId);
      if (childIds.length === 0 || this.disposed) continue;
      const loaded = await digestStore.loadMany(childIds);
      for (const childId of childIds) {
        if (visited.has(childId) || this.disposed) continue;
        visited.add(childId);
        const childOrigin = loaded.get(childId)?.get(SessionOriginField);
        if (!(childOrigin instanceof AgentTeamOrigin)) continue;
        if (childOrigin.teamRootId !== this.sessionId) continue;
        queue.push(childId);
        if (this.archives && (await this.archives.isArchived(childId))) continue;
        if (!(await this.sessionsManager.exists(childId))) continue;
        this.ensureMemberBox(childId, childOrigin.name);
      }
    }
  }

  private ensureMemberBox(id: SessionId, name: string): MemberBox {
    const root = this.rootService;
    let box = root._members.get(name);
    if (!box) {
      box = new MemberBox(id, name);
      root._members.set(name, box);
    }
    return box;
  }

  private recordEvent(event: TeamEvent): void {
    this.rootService._events.push(event);
  }

  private resolveMemberBox(target: string): MemberBox {
    const root = this.rootService;
    const byName = root._members.get(target);
    if (byName) return byName;
    for (const box of root._members.values()) {
      if (box.id === target) return box;
    }
    throw new Error(`Unknown team session '${target}'.`);
  }

  async spawn(options: SpawnSessionOptions = {}, signal?: AbortSignal): Promise<TeamSession> {
    signal?.throwIfAborted();
    const root = this.rootService;
    if (!(await this.sessionsManager.exists(this.sessionId))) {
      throw new Error("Source session no longer exists.");
    }

    let name = options.name;
    for (let i = 1; name === undefined; i++) {
      if (!root._members.has(`session-${i}`)) name = `session-${i}`;
    }
    if (root._members.has(name)) {
      throw new Error(`Team session '${name}' already exists.`);
    }

    const sourceDigest = this.digestStore?.digests.get(this.sessionId);
    const id = brand<SessionId>(crypto.randomUUID());
    const preset = await this.resolvePreset(options.preset, sourceDigest?.get(sessionPresetField));
    const { model, modelOptions } = this.resolveModel(
      options.model,
      sourceDigest?.get(sessionModelIdField),
      sourceDigest?.get(SessionModelOptionsField),
    );
    const workspaceId = sourceDigest?.get(sessionWorkspaceIdField);
    const origin = AgentTeamOrigin.create({ name, teamRootId: root._teamRootId });

    const digest = this.digestStore?.get(id);
    if (digest) {
      if (workspaceId !== undefined) digest.set(sessionWorkspaceIdField, workspaceId);
      digest.set(sessionParentIdField, this.sessionId);
      digest.set(sessionCreatedAtField, Date.now());
      if (model !== undefined) digest.set(sessionModelIdField, model);
      if (preset !== undefined) digest.set(sessionPresetField, preset);
      digest.set(SessionOriginField, origin);
      if (modelOptions !== undefined) digest.set(SessionModelOptionsField, modelOptions);
      digest.set(sessionTitleField, name);
      digest.set(sessionTitleSourceField, "custom");
    }

    let forkedClosingMessages: readonly Message[] = [];
    if (options.fork) {
      const sourceScope = this.runtimes?.scopeOf(this.sessionId);
      const sourceContext =
        sourceScope && !sourceScope.isDisposed ? sourceScope.getOptional(Context) : undefined;
      if (sourceContext) {
        forkedClosingMessages = await forkContextLosslessly(sourceContext, `session:${id}`, name);
      }
    }

    await this.sessionsManager.create(id);

    const box = root.ensureMemberBox(id, name);
    if (this.runtimes) {
      using lease = await this.runtimes.acquire(id);
      if (forkedClosingMessages.length > 0) {
        const childContext = lease.scope.getOptional(Context);
        childContext?.commit(forkedClosingMessages);
      }
    }

    root.recordEvent({
      type: "spawn",
      session: name,
      detail: preset?.id,
      timestamp: Date.now(),
    });

    return this.createHandle(box, signal);
  }

  get(target: string, signal?: AbortSignal): TeamSession | undefined {
    const root = this.rootService;
    const byName = root._members.get(target);
    if (byName) return this.createHandle(byName, signal);
    for (const box of root._members.values()) {
      if (box.id === target) return this.createHandle(box, signal);
    }
    return undefined;
  }

  sessions(): readonly TeamSessionStatus[] {
    const root = this.rootService;
    const list: TeamSessionStatus[] = [];
    for (const box of root._members.values()) {
      list.push(this.computeStatus(box));
    }
    return list;
  }

  models(): readonly TeamModelInfo[] {
    this.modelSelection?.ensureModels();
    return (this.modelSelection?.models ?? []).map((m) => ({
      id: m.id,
      name: m.name,
      ...(m.provider !== undefined ? { providerId: m.provider } : {}),
    }));
  }

  async send(to: string | readonly string[], data: unknown): Promise<void> {
    const targets = Array.isArray(to) ? to : [to];
    if (targets.length === 0) return;

    for (const target of targets) {
      const box = this.resolveMemberBox(target);
      await this.deliverToBox(box, this._sessionName, data);
    }
  }

  async wait(
    options: { readonly from?: string | readonly string[]; readonly timeoutMs?: number } = {},
    signal?: AbortSignal,
  ): Promise<TeamMessage | null> {
    signal?.throwIfAborted();
    const box = this.ensureMemberBox(this.sessionId, this._sessionName);
    const fromSet =
      options.from === undefined
        ? undefined
        : new Set(Array.isArray(options.from) ? options.from : [options.from]);

    const existingIdx = box.inbox.findIndex((m) => !fromSet || fromSet.has(m.from));
    if (existingIdx !== -1) {
      return box.inbox.splice(existingIdx, 1)[0]!;
    }

    return new Promise<TeamMessage | null>((resolvePromise, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        cleanup();
        reject(signal?.reason ?? new Error("Wait aborted"));
      };
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const idx = box.waiters.indexOf(waiter);
        if (idx !== -1) box.waiters.splice(idx, 1);
      };
      const waiter: Waiter = {
        fromFilter: fromSet,
        resolve: (msg) => {
          cleanup();
          resolvePromise(msg);
        },
        cleanup,
      };
      box.waiters.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (options.timeoutMs !== undefined && options.timeoutMs >= 0) {
        timer = setTimeout(() => {
          waiter.resolve(null);
        }, options.timeoutMs);
      }
    });
  }

  async btw(target: string, question: string, signal?: AbortSignal): Promise<string> {
    const box = this.resolveMemberBox(target);
    if (!this.runtimes) {
      throw new Error(`Team session '${box.name}' has no runtime manager.`);
    }
    using lease = await this.runtimes.acquire(box.id);
    const scope = lease.scope;
    const input = scope.getOptional(ModelInput);
    const context = scope.getOptional(Context);
    const model = scope.getOptional(ModelSelectionService);
    if (!input || !context || !model) {
      throw new Error(`Team session '${box.name}' is not active.`);
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const messages = await buildBtwMessages({
        input,
        context,
        question,
        signal: controller.signal,
      });
      const stream = model.stream({
        messages,
        signal: controller.signal,
        usageSource: BtwUsageSource.create(),
      });
      let text = "";
      for await (const chunk of stream) {
        controller.signal.throwIfAborted();
        if (chunk instanceof TextDeltaChunk) {
          text += chunk.delta;
        }
      }
      if (!text) {
        const res = await stream.result();
        for (const block of res.message.content) {
          if (block instanceof TextBlock) text += block.text;
        }
      }
      return text;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async abort(target: string | readonly string[], reason?: string): Promise<void> {
    const targets = Array.isArray(target) ? target : [target];
    for (const t of targets) {
      const box = this.resolveMemberBox(t);
      const scope = this.runtimes?.scopeOf(box.id);
      const chatControl =
        scope && !scope.isDisposed ? scope.getOptional(ChatControlService) : undefined;
      box.abortedReason = reason ?? "aborted";
      chatControl?.abort();
      this.rootService.recordEvent({
        type: "abort",
        session: box.name,
        detail: reason,
        timestamp: Date.now(),
      });
    }
  }

  private async deliverToBox(box: MemberBox, from: string, data: unknown): Promise<void> {
    const root = this.rootService;
    const now = Date.now();
    const message: TeamMessage = {
      from,
      data,
    };

    root.recordEvent({
      type: "send",
      session: from,
      detail: `-> ${box.name}`,
      timestamp: now,
    });

    const waiterIdx = box.waiters.findIndex((w) => !w.fromFilter || w.fromFilter.has(from));
    if (waiterIdx !== -1) {
      const waiter = box.waiters[waiterIdx]!;
      waiter.resolve(message);
      return;
    }

    if (!this.runtimes) {
      box.inbox.push(message);
      return;
    }
    using lease = await this.runtimes.acquire(box.id);
    const chatControl = lease.scope.getOptional(ChatControlService);
    const context = lease.scope.getOptional(Context);
    if (!chatControl || !context) {
      box.inbox.push(message);
      return;
    }

    box.abortedReason = undefined;
    const userMessage = UserMessage.create({
      triggersStep: true,
      content: [
        TextBlock.create({
          text: `[Team message from ${from}]:\n${formatMessageData(data)}`,
        }),
      ],
    });
    context.pending.push(userMessage);
    if (!chatControl.isRunning.value) {
      chatControl.resume();
    }
  }

  private computeStatus(box: MemberBox): TeamSessionStatus {
    const scope = this.runtimes?.scopeOf(box.id);
    const activeScope = scope && !scope.isDisposed ? scope : undefined;
    const chatControl = activeScope?.getOptional(ChatControlService);
    const context = activeScope?.getOptional(Context);
    const preset = this.digestStore?.digests.get(box.id)?.get(sessionPresetField);

    const isRunning = chatControl?.isRunning.value ?? false;
    let error: string | undefined;
    if (!isRunning) {
      const stop = context?.state.get(StopField);
      if (box.abortedReason !== undefined) {
        error = box.abortedReason;
      } else if (stop !== undefined && !(stop instanceof AbortedErrorInfo)) {
        error = stop.message;
      }
    }

    return {
      id: box.id,
      name: box.name,
      preset: preset?.id,
      isRunning,
      error,
    };
  }

  private createHandle(box: MemberBox, signal?: AbortSignal): TeamSession {
    return {
      id: box.id,
      name: box.name,
      send: (data) => {
        signal?.throwIfAborted();
        return this.send(box.name, data);
      },
      wait: (timeoutMs) => this.wait({ from: box.name, timeoutMs }, signal),
      btw: (question) => this.btw(box.name, question, signal),
      abort: (reason) => this.abort(box.name, reason),
      status: async () => this.computeStatus(box),
    };
  }

  private resolveModel(
    override: ModelOverride | undefined,
    fallbackId: ModelId | undefined,
    fallbackOptions: Readonly<Record<string, ModelOptionValue>> | undefined,
  ): {
    readonly model: ModelId | undefined;
    readonly modelOptions: Readonly<Record<string, ModelOptionValue>> | undefined;
  } {
    if (override === undefined) {
      return { model: fallbackId, modelOptions: fallbackOptions };
    }
    if (typeof override === "string") {
      return { model: brand<ModelId>(override), modelOptions: fallbackOptions };
    }
    const mergedOptions =
      override.options === undefined
        ? fallbackOptions
        : ({ ...fallbackOptions, ...override.options } as Readonly<
            Record<string, ModelOptionValue>
          >);
    return {
      model: brand<ModelId>(override.id),
      modelOptions: mergedOptions,
    };
  }

  private async resolvePreset(
    presetOption: SpawnSessionOptions["preset"],
    fallback: AgentPreset | undefined,
  ): Promise<AgentPreset | undefined> {
    if (presetOption === undefined) return fallback;
    if (presetOption instanceof AgentPreset) return presetOption;
    const byId = this.presetRegistry?.presets.get(brand<AgentPresetId>(presetOption));
    if (byId) return byId;
    if (!this.identity) {
      throw new Error("HarnessIdentityService is required to load a preset from file path.");
    }
    const path = OsFsPath.create({
      harnessId: this.identity.id,
      path: this.cwd ? this.cwd.resolve(presetOption) : resolve(presetOption),
    });
    if (!this.moduleLoader) {
      throw new Error("ModuleLoaderService is required to load a preset module.");
    }
    return loadAgentPresetModule(this.moduleLoader, path);
  }
}
