import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { AgentsMdService } from "@harness/agents-md";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { ChatRunService } from "@harness/chat-run";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import { ContextSizeService } from "@harness/context-size";
import { CwdService } from "@harness/cwd";
import {
  createDescriptor,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
  type Scope,
} from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { ImageStorageService } from "@harness/image-storage";
import {
  DeveloperMessage,
  extractText,
  ImageBlock,
  LlmService,
  Message,
  MessageMeta,
  Modality,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type ContentBlock,
  type LlmModelInfo,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { PiCompactionService } from "@harness/pi-compaction";
import { SessionDigestService } from "@harness/session-digest";
import { SessionCatalog, SessionMeta } from "@harness/session-catalog";
import { SessionTitleService } from "@harness/session-title";
import { SessionManager } from "@harness/session-manager";
import { SessionStatusService } from "@harness/session-status";
import { SkillsService } from "@harness/skills";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { SyncedArrayHost, SyncedValueHost } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { computed, effectScope, watch, type ComputedRef } from "reactivity";
import { empty, single } from "./iterables.ts";
import { useChatSteer } from "./steer.ts";
import {
  ChatDurationField,
  ChatReasoningField,
  TurnGroupField,
  type ChatModel,
  type ChatModelCapability,
  type ChatRunEnd,
  type ChatRunOptions,
  type ChatReasoning,
  type ChatRunState,
  type ChatStreamEvent,
  type ChatMessagesPage,
} from "./types.ts";

interface RunOutcome {
  readonly proceed: boolean;
  readonly notice: string;
  readonly end: ChatRunEnd;
}

// Extensible lifecycle hooks for the session's chat runtime.
export interface ChatSessionHooks {
  readonly setupAgent: HookSlot<void>;
  readonly runEnd: HookSlot<ChatRunEnd>;
}

function resolveSessionPresetId(
  catalog: SessionCatalog,
  workspaces: WorkspaceCatalog,
  presets: AgentPresetRegistry,
  sessionId: string,
): string | undefined {
  const session = catalog.get(sessionId);
  return (
    session?.presetId ??
    workspaces.resolve(session?.workspaceId)?.defaultPresetId ??
    presets.defaultId
  );
}

// Provides the chat runtime in every session scope; the agent runtime mounts once the session activates.
export function useChatSessions(): void {
  inject(SessionManager).useSessionSetup(({ id, scope }) => {
    const catalog = inject(SessionCatalog);
    const workspaces = inject(WorkspaceCatalog);
    const cwd = workspaces.resolve(catalog.get(id)?.workspaceId)?.folders[0]?.trim();
    useServices([
      createDescriptor(CwdService, cwd || undefined),
      // ChatSession selects the session's model.
      createDescriptor(ModelSelectionService, { provider: "", model: "" }),
      SkillsService,
      SlashCommandRegistry,
      ChatRunService,
    ]);
    // Run preset.prepare() before instantiating ChatSession so preset-provided services take effect without rebuilding ChatSession.
    useSetup(() => {
      const presets = inject(AgentPresetRegistry);
      const presetId = trackSetupDependency(() =>
        resolveSessionPresetId(catalog, workspaces, presets, id),
      );
      trackSetupDependency(() => presets.presets.get(presetId ?? ""))?.prepare();
    });
    useServices([createDescriptor(ChatSession, id, scope)]);
    const session = inject(ChatSession);
    // ChatSession.activate() provides Context outside this setup, so the runtime survives hot updates.
    useSetup(() => {
      if (!optionalInject(Context)) return;
      const presetId = catalog.get(id)?.presetId;
      useServices([
        createDescriptor(SessionDigestService, { id }),
        SessionStatusService,
        ContextSizeService,
        PiCompactionService,
        AgentsMdService,
        ToolCallService,
        AgentLoop,
        ContextInjectionService,
      ]);
      session.hooks.setupAgent.run(undefined);
      inject(ContextInjectionService).useSource(
        "workspace:instructions",
        () => {
          const prompt = session.workspacePrompt();
          return prompt
            ? DeveloperMessage.create({ content: [TextBlock.create({ text: prompt })] })
            : undefined;
        },
        {
          formatUpdate: (next) =>
            DeveloperMessage.create({
              content: [
                TextBlock.create({
                  text: `Updated workspace context (this supersedes all earlier workspace instructions and folders in this conversation):\n\n${extractText(next.content)}`,
                }),
              ],
            }),
          formatRemoval: () =>
            DeveloperMessage.create({
              content: [
                TextBlock.create({
                  text: "The previously provided workspace instructions and additional folders no longer apply.",
                }),
              ],
            }),
        },
      );
      // Read from the registry so a re-registered preset (e.g. after a hot update) takes over.
      trackSetupDependency(() => inject(AgentPresetRegistry).presets.get(presetId ?? ""))?.setup();
    });
  });
}

// The chat runtime of one session: its input queues, run state, runs and history.
export class ChatSession {
  readonly pending = new SyncedArrayHost<UserMessage>();
  readonly queue = new SyncedArrayHost<UserMessage>();
  readonly status = new SyncedValueHost<ChatRunState>({ runId: null, before: 0, notice: "" });
  readonly releasableCallIds = new SyncedValueHost<string[]>([]);
  readonly hooks: ChatSessionHooks = {
    setupAgent: new HookSlot<void>(),
    runEnd: new HookSlot<ChatRunEnd>(),
  };
  private emit: ((event: ChatStreamEvent) => void) | undefined;
  private readonly catalog = inject(SessionCatalog);
  private readonly sessionTitle = optionalInject(SessionTitleService);
  private readonly workspaces = inject(WorkspaceCatalog);
  private readonly llm = inject(LlmService);
  private readonly presetRegistry = inject(AgentPresetRegistry);
  private readonly images = inject(ImageStorageService);
  private readonly run = inject(ChatRunService<ChatStreamEvent>);
  private readonly selection = inject(ModelSelectionService);
  private readonly sessionId: string;
  private readonly scope: Scope;

  constructor(sessionId: string, scope: Scope) {
    this.sessionId = sessionId;
    this.scope = scope;
    if (!this.run.isRunning) this.select(this.resolveModel(this.catalog.get(sessionId)?.modelId));
  }

  // Activates a persisted session; drafts have no history yet.
  get context(): Context {
    const summary = this.catalog.get(this.sessionId);
    if (!summary || summary.draft) throw new Error("A draft session has no context yet.");
    return this.activate(this.resolvePreset());
  }

  async loadMessages(
    options?: { readonly before?: number; readonly limit?: number },
  ): Promise<ChatMessagesPage> {
    const limit = Math.min(Math.max(options?.limit ?? 30, 1), 100);
    if (this.catalog.get(this.sessionId)?.draft) return { messages: [], nextBefore: null, hasMore: false };
    const context = this.context;
    const chunks: Message[][] = [];
    let count = 0;
    let nextBefore: number | null = null;
    let hasMore = false;

    const visible = (message: Message) => message.meta.get(SupplementaryField) !== true;
    const pending = context.pending.filter(visible);
    if (options?.before === undefined && pending.length > 0) {
      chunks.push(pending);
      count += pending.length;
    }

    for await (const batch of context.readBackward(
      options?.before !== undefined ? { before: options.before } : undefined,
    )) {
      if (count >= limit) {
        hasMore = true;
        break;
      }
      const messages = batch.messages.filter(visible);
      chunks.push(messages);
      count += messages.length;
      nextBefore = batch.index;
    }

    return {
      messages: chunks.reverse().flat().map((message) => Message.serialize(message)),
      nextBefore: hasMore ? nextBefore : null,
      hasMore,
    };
  }

  start(options?: ChatRunOptions): void {
    this.begin(options);
  }

  stream(options?: ChatRunOptions): AsyncIterable<ChatStreamEvent> {
    const error = this.begin(options);
    return error ? single({ type: "error", message: error }) : this.attach();
  }

  attach(signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    return this.run.subscribe(signal) ?? empty();
  }

  abort(): boolean {
    return this.run.abort();
  }

  releaseTool(callId: string): boolean {
    return this.scope.getOptional(ToolCallService)?.release(callId) ?? false;
  }

  acknowledgeStatus(): void {
    const status = this.scope.getOptional(SessionStatusService);
    status?.set(status.current.value?.acknowledge());
  }

  // The preset locks once the first run starts and persists the draft.
  configure(options: ChatRunOptions): void {
    const current = this.catalog.get(this.sessionId);
    const locked = current?.draft !== true;
    const nextPresetId = locked ? undefined : options.presetId;
    const presetChanged =
      nextPresetId !== undefined &&
      nextPresetId !== current?.presetId &&
      options.modelId === undefined;
    this.catalog.configure(this.sessionId, {
      modelId: presetChanged ? null : options.modelId,
      presetId: nextPresetId,
    });
    const summary = this.catalog.get(this.sessionId);
    if (summary?.modelId && options.reasoning !== undefined) {
      const choices = { ...this.reasoningChoices() };
      if (options.reasoning === null) delete choices[summary.modelId];
      else choices[summary.modelId] = options.reasoning;
      const nextMeta = SessionMeta.deserialize(summary.meta).set(ChatReasoningField, choices);
      this.catalog.setMeta(this.sessionId, SessionMeta.serialize(nextMeta));
    }
  }

  private reasoningChoices(): Readonly<Record<string, ChatReasoning>> {
    return SessionMeta.deserialize(this.catalog.get(this.sessionId)?.meta).get(ChatReasoningField) ?? {};
  }

  private begin(options: ChatRunOptions | undefined): string | undefined {
    this.configure(options ?? {});
    this.catalog.touch(this.sessionId);
    return this.run.isRunning ? undefined : this.startNext();
  }

  // Appends to the agent's context; a trigger starts a turn when idle so the agent can act on it.
  append(message: Message, options?: { readonly trigger?: boolean }): void {
    this.context.pending.push(message);
    this.emit?.({ type: "message", message: Message.serialize(message) });
    if (options?.trigger && !this.run.isRunning) this.startNext(true);
  }

  private startNext(force = false): string | undefined {
    const { pending, queue } = this;
    if (pending.items.length === 0) {
      const head = queue.items[0];
      if (!head && force) return this.launch();
      if (!head) return undefined;
      let count = 1;
      while (count < queue.items.length && turnGroupOf(queue.items[count]!) === turnGroupOf(head)) {
        count++;
      }
      pending.items.push(...queue.items.splice(0, count));
    }
    return this.launch();
  }

  private launch(): string | undefined {
    const { status } = this;
    const session = this.catalog.get(this.sessionId);
    const model = this.resolveModel(session?.modelId);
    const presetId = this.resolvePreset();
    const preset = presetId !== undefined ? this.presetRegistry.presets.get(presetId) : undefined;
    const needsModel = preset?.modelManaged !== true;
    if (!preset || (needsModel && !model)) {
      const error = !preset ? `Unknown agent: ${presetId ?? "(none)"}` : "No model is available.";
      status.value = { ...status.value, notice: `Request failed: ${error}` };
      return error;
    }

    if (needsModel) this.select(model);
    const context = this.activate(preset.id);
    this.catalog.commit(this.sessionId);
    status.value = {
      runId: crypto.randomUUID(),
      before: context.batchCount,
      notice: "",
    };
    this.run.start(async (emit, signal) => {
      let outcome: RunOutcome = { proceed: false, notice: "", end: { stopReason: "error" } };
      this.emit = emit;
      try {
        outcome = await this.runAgent(emit, signal);
      } finally {
        this.emit = undefined;
        status.value = { ...status.value, runId: null, notice: outcome.notice };
      }
      this.hooks.runEnd.run(outcome.end);
      if (outcome.proceed) this.startNext();
    });
    return undefined;
  }

  private select(model: LlmModelInfo | undefined): void {
    if (!model) return;
    const value = this.reasoningChoices()[model.id];
    const supported = (model.reasoning === true && typeof value === "boolean") ||
      (Array.isArray(model.reasoning) && typeof value === "string" && model.reasoning.includes(value));
    this.selection.select({ provider: model.provider, model: model.id, reasoning: supported ? value : undefined });
  }

  private resolveModel(modelId: string | undefined): LlmModelInfo | undefined {
    const models = this.llm.models;
    return models.find((item) => item.id === modelId) ?? models[0];
  }

  readonly selectedPresetId: ComputedRef<string | undefined> = computed(() => this.resolvePreset());

  readonly models: ComputedRef<readonly ChatModel[]> = computed(() => {
    const presetId = this.selectedPresetId.value;
    const preset = presetId !== undefined ? this.presetRegistry.presets.get(presetId) : undefined;
    if (preset?.modelManaged || preset?.models) {
      return (preset.models ?? []).map((model) => ({
        ...model,
        capabilities: model.reasoning ? [{ id: "reasoning", label: "Reasoning" }] : undefined,
      }));
    }
    return this.llm.models.map(toChatModel);
  });

  private resolvePreset(): string | undefined {
    return resolveSessionPresetId(this.catalog, this.workspaces, this.presetRegistry, this.sessionId);
  }

  // Mounts the agent runtime once; the preset written here is fixed from then on.
  private activate(presetId: string | undefined): Context {
    if (!this.scope.getOptional(Context)) {
      if (this.catalog.get(this.sessionId)?.presetId !== presetId) {
        this.catalog.configure(this.sessionId, { presetId });
      }
      this.scope.provide(createDescriptor(Context, { id: this.sessionId }));
    }
    return this.scope.get(Context);
  }

  workspacePrompt(): string | undefined {
    const workspace = this.workspaces.resolve(this.catalog.get(this.sessionId)?.workspaceId);
    const parts: string[] = [];
    const extraFolders = workspace?.folders.slice(1).filter((f) => f.trim().length > 0) ?? [];
    if (extraFolders.length > 0) {
      parts.push(`Additional workspace folders:\n${extraFolders.map((f) => `- ${f}`).join("\n")}`);
    }
    if (workspace?.instructions.trim()) {
      parts.push(`Workspace instructions:\n${workspace.instructions.trim()}`);
    }
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  }

  private async runAgent(
    emit: (event: ChatStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<RunOutcome> {
    const context = this.scope.get(Context);
    const loop = this.scope.get(AgentLoop);
    const { pending } = this;
    const consumed: UserMessage[] = [];
    let produced = false;
    let failure: string | undefined;
    let reply: string | undefined;

    const publish = (message: Message) =>
      emit({ type: "message", message: Message.serialize(message) });
    const take = (messages: UserMessage[]) => {
      consumed.push(...messages);
      messages.forEach(publish);
      const first = messages[0];
      if (first && this.catalog.get(this.sessionId)?.title === undefined) {
        if (this.sessionTitle) {
          this.sessionTitle.generateTitle(first.content, { signal });
        } else {
          const title = extractText(first.content).slice(0, 42) || "Review attachments";
          this.catalog.rename(this.sessionId, title);
        }
      }
    };

    const initial = pending.items.splice(0);
    take(initial);
    for (const message of initial) {
      context.pending.push(await this.loadImages(message));
    }

    const hooks = effectScope();
    let stepStartedAt = Date.now();
    hooks.run(() => {
      loop.hooks.transformContext.use(async (_input, next) => {
        const payload = await next();
        stepStartedAt = Date.now();
        return payload;
      });
      this.scope.get(ToolCallService).hooks.streamOutput.use(({ callId, delta }, next) => {
        emit({ type: "tool_output", id: callId, delta });
        return next();
      });
      // shouldSend is synchronous, so steered messages skip image loading.
      loop.hooks.shouldSend.use((_input, next) => {
        const messages = pending.items.splice(0);
        take(messages);
        context.pending.push(...messages);
        return next();
      });
      useChatSteer({ loop, toolCall: this.scope.get(ToolCallService), pending });
      const toolCall = this.scope.get(ToolCallService);
      watch(
        () => [...toolCall.releasableCallIds],
        (ids) => {
          this.releasableCallIds.value = ids;
        },
        { immediate: true, flush: "sync" },
      );
      loop.hooks.streamChunk.use((chunk, next) => {
        if (chunk.type !== "finish") {
          if (chunk.type === "tool_call_start") produced = true;
          if (chunk.type === "text_delta" && chunk.delta.trim().length > 0) produced = true;
          emit({ type: "chunk", chunk });
        }
        return next();
      });
      loop.hooks.handleOutput.use(async ({ response }, next) => {
        await next();
        response.message.meta.set(ChatDurationField, Date.now() - stepStartedAt);
        publish(response.message);
        const text = extractText(response.message.content);
        if (text.trim()) reply = text;
        const callIds = new Set(
          response.message.content
            .filter((block): block is ToolCallBlock => block instanceof ToolCallBlock)
            .map((block) => block.id),
        );
        for (const message of context.pending) {
          if (message instanceof ToolResultMessage && callIds.has(message.toolCallId)) {
            publish(message);
          }
        }
      });
    });

    const onAbort = () => loop.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let thrown = false;
    try {
      if (!signal.aborted && (await loop.run()) === "max_tokens") {
        failure = "Model stopped after reaching max_tokens.";
      }
    } catch (error) {
      thrown = true;
      if (!signal.aborted) failure = error instanceof Error ? error.message : String(error);
    } finally {
      this.releasableCallIds.value = [];
      signal.removeEventListener("abort", onAbort);
      hooks.stop();
    }
    if (failure !== undefined) emit({ type: "error", message: failure });

    const end: ChatRunEnd = signal.aborted
      ? { stopReason: "aborted" }
      : failure !== undefined
        ? { stopReason: "error", error: failure }
        : { stopReason: "completed", reply };
    if ((signal.aborted || failure !== undefined) && !produced) {
      const ids = new Set(consumed.map(({ id }) => id));
      const kept = context.pending.filter(({ id }) => !ids.has(id));
      context.pending.splice(0, context.pending.length, ...kept);
      pending.items.unshift(...consumed);
      return {
        proceed: false,
        notice:
          failure !== undefined
            ? `Request failed: ${failure} — message returned to queue.`
            : "",
        end,
      };
    }
    if (!thrown && context.pending.length > 0) context.batch();
    return {
      proceed: !signal.aborted && failure === undefined,
      notice: failure !== undefined ? `Request failed: ${failure}` : "",
      end,
    };
  }

  private async loadImages(message: UserMessage): Promise<UserMessage> {
    const content: ContentBlock[] = [];
    for (const block of message.content) {
      const id = block instanceof ImageBlock && !block.data ? block.fileId : undefined;
      const loaded = id ? await this.images.readBase64(id) : null;
      if (!loaded || !(block instanceof ImageBlock)) {
        content.push(block);
        continue;
      }
      content.push(
        ImageBlock.create({
          mimeType: loaded.mimeType,
          data: loaded.data,
          url: block.url,
          fileId: block.fileId,
          filename: block.filename,
          width: block.width,
          height: block.height,
          detail: block.detail,
        }),
      );
    }
    return UserMessage.create({ id: message.id, meta: message.meta, content });
  }
}

function turnGroupOf(message: UserMessage): string {
  return message.meta.get(TurnGroupField) ?? message.id;
}

export function toChatModel(model: LlmModelInfo): ChatModel {
  const { id, name, provider, reasoning, defaultReasoning, contextWindow, maxTokens } = model;
  const capabilities = new Map<string, ChatModelCapability>();
  if (reasoning === true || (Array.isArray(reasoning) && reasoning.length > 0)) {
    capabilities.set("reasoning", { id: "reasoning", label: "Reasoning" });
  }
  if (model.supportsToolCalls ?? Boolean(model.freeformSyntaxes?.length)) {
    capabilities.set("tools", { id: "tools", label: "Tool calling" });
  }
  for (const modality of model.inputModalities) {
    const { label, icon } = modality;
    if (label === undefined) continue;
    const capabilityId = Modality.getVariantChain(modality).at(-1);
    if (capabilityId) capabilities.set(capabilityId, { id: capabilityId, label, icon });
  }
  for (const capability of model.capabilities ?? []) capabilities.set(capability.id, capability);
  return {
    id,
    name,
    provider,
    reasoning,
    defaultReasoning,
    contextWindow,
    maxTokens,
    capabilities: [...capabilities.values()],
  };
}
