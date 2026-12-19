import { ExtensibleFields } from "@harness/variants";
import {
  clampThinkingLevel,
  getCurrentTools,
  getSupportedThinkingLevels,
  lazyStream,
  type Api,
  type AssistantMessageEvent,
  type Context as PiContext,
  type Model,
  type ModelsSimpleStreamOptions,
  type ModelThinkingLevel,
  type Provider,
  type SimpleStreamOptions,
  type StreamOptions,
  type Tool,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  type CacheWarmingMode,
  type CacheWarmingStatus,
  type ExtensionRunner,
  type ModelRuntime,
  type SessionEntry,
  type SessionManager,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createDescriptor, inject, optionalInject, useServices, type Scope } from "@harness/di";
import {
  AbortedErrorInfo,
  CacheReadTokensField,
  CacheWriteTokensField,
  FunctionToolDeclaration,
  ImageBlock,
  InputTokensField,
  LlmUsage,
  MaxTokensErrorInfo,
  OutputTokensField,
  StreamFinishChunk,
  StreamStartChunk,
  TextBlock,
  TextDeltaChunk,
  TextEndChunk,
  TextStartChunk,
  ThinkingBlock,
  ThinkingDeltaChunk,
  ThinkingEndChunk,
  ThinkingStartChunk,
  ToolCallBlock,
  ToolCallDeltaChunk,
  ToolCallEndChunk,
  ToolCallStartChunk,
  ToolResultMessage,
  UnknownErrorInfo,
  UserMessage,
  type LlmChunk,
  type LlmStream,
  type ToolCallId,
} from "@harness/llm";
import { brand } from "@harness/brand";
import {
  ImageModality,
  LlmModelInfo,
  MaxTokensField,
  ModelContextWindowField,
  ModelInputModalitiesField,
  ModelMaxTokensField,
  ModelOptions,
  ModelOutputModalitiesField,
  ModelService,
  ModelUsageSource,
  type ModelId,
  type ModelProviderId,
  TemperatureField,
  TextModality,
  type ModelRequest,
  type ModelServiceRequest,
} from "@harness/model";
import {
  DelegatingModelService,
  ModelProvider,
  ModelProviderManager,
} from "@harness/model-provider";
import { projectSystemPrompt } from "@harness/llm-system-prompt";
import { AddToolMessage, RemoveToolMessage } from "@harness/tool-call";
import { ReasoningCapabilityField, ReasoningField } from "@harness/model-selection";
import { variant } from "@harness/variants";

@variant("core:pi-coding-agent:extension-usage-source")
class PiExtensionUsageSource extends ModelUsageSource {
  override get label(): string {
    return "Extension";
  }
}
import {
  fromPiAssistant,
  toPiMessages,
  type PiAssistant,
  type PiMessage,
  type PiUsageEntry,
} from "./extension-content.ts";
import { fromPiMessage } from "./extension-context.ts";
import { PiEvents } from "./pi-events.ts";
import { fromPiTool } from "./tool-declarations.ts";

interface CacheWarmRequest {
  readonly model: Model<Api>;
  readonly context: PiContext;
  readonly options: ModelsSimpleStreamOptions;
}

const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
export const { isVirtualModel, getVirtualModelState, findLatestResponse } = (await import(
  new URL("core/virtual-models.js", sdk).href
)) as {
  isVirtualModel(model: Pick<Model<Api>, "api">): boolean;
  getVirtualModelState(branch: readonly SessionEntry[], provider: string, modelId: string): unknown;
  findLatestResponse(messages: readonly PiMessage[]): PiAssistant | undefined;
};

export const { CacheWarmer } = (await import(new URL("core/cache-warmer.js", sdk).href)) as {
  CacheWarmer: new (
    models: Pick<ModelRuntime, "streamSimple">,
    transcript: Pick<SessionManager, "appendUsage" | "getBranch">,
    getMode: () => CacheWarmingMode,
    decide: ExtensionRunner["emitCacheWarmingDecision"],
  ) => {
    readonly status: CacheWarmingStatus;
    onWarmed?: (entry: PiUsageEntry) => void;
    start(request: CacheWarmRequest, isCurrent: () => boolean): void;
    onAgentSettled(): void;
    onModeChanged(): void;
    cancel(): void;
  };
};

export class PiRuntimeApiKey {
  provider?: string;
  readonly key?: string;

  constructor(key?: string) {
    this.key = key;
  }

  async apply(runtime: ModelRuntime): Promise<void> {
    if (this.key && this.provider) await runtime.setRuntimeApiKey(this.provider, this.key);
  }
}

export const DEFAULT_THINKING_LEVEL = "medium";

function toPiModelId(model: Pick<LlmModelInfo, "id" | "provider">): string {
  const prefix = `${model.provider}/`;
  return model.id.startsWith(prefix) ? model.id.slice(prefix.length) : model.id;
}

function toHarnessModel(model: Model<Api>): LlmModelInfo {
  const prefix = `${model.provider}/`;
  return LlmModelInfo.create({
    id: brand<ModelId>(model.id.startsWith(prefix) ? model.id : `${prefix}${model.id}`),
    provider: brand<ModelProviderId>(model.provider),
    name: model.name,
  })
    .set(ModelInputModalitiesField, [
      TextModality.create(),
      ...(model.input.includes("image") ? [ImageModality.create()] : []),
    ])
    .set(ModelOutputModalitiesField, [TextModality.create()])
    .set(ModelContextWindowField, model.contextWindow)
    .set(ModelMaxTokensField, model.maxTokens)
    .set(ReasoningCapabilityField, {
      supported: model.reasoning ? getSupportedThinkingLevels(model) : false,
    });
}

const nativeThinkingLevels: readonly ModelThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function supportsNativePiModel(model: LlmModelInfo): boolean {
  const reasoning = model.get(ReasoningCapabilityField)?.supported ?? false;
  return (
    reasoning === false ||
    (Array.isArray(reasoning) && nativeThinkingLevels.some((level) => reasoning.includes(level)))
  );
}

function toNativePiModel(model: LlmModelInfo): Model<Api> {
  if (!supportsNativePiModel(model)) {
    throw new Error(`Model thinking options cannot be represented in Pi: ${model.provider}/${model.id}`);
  }
  const reasoning = model.get(ReasoningCapabilityField)?.supported ?? false;
  return {
    id: toPiModelId(model),
    name: model.name,
    provider: model.provider,
    api: "harness-native",
    baseUrl: "",
    input: (model.get(ModelInputModalitiesField) ?? []).flatMap<"text" | "image">((modality) =>
      modality instanceof TextModality ? ["text"]
        : modality instanceof ImageModality ? ["image"] : [],
    ),
    reasoning: reasoning !== false,
    thinkingLevelMap: Array.isArray(reasoning)
      ? Object.fromEntries(
          nativeThinkingLevels.map((level) => [
            level,
            reasoning.includes(level) ? level : null,
          ]),
        )
      : undefined,
    contextWindow: model.get(ModelContextWindowField) ?? 0,
    maxTokens: model.get(ModelMaxTokensField) ?? 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function streamNative(
  llm: ModelProviderManager,
  model: Model<Api>,
  context: TranscriptContext,
  options?: StreamOptions & Pick<SimpleStreamOptions, "reasoning">,
) {
  // Pi's simple API represents Off by omitting reasoning.
  const thinkingLevel: ModelThinkingLevel = options?.reasoning ?? "off";
  async function* stream(): AsyncGenerator<AssistantMessageEvent> {
    if (!getSupportedThinkingLevels(model).includes(thinkingLevel)) {
      throw new Error(
        `Thinking level ${thinkingLevel} is not supported by ${model.provider}/${model.id}`,
      );
    }
    const prefixed = `${model.provider}/${model.id}`;
    const modelId = brand<ModelId>(
      llm.models.some((candidate) => candidate.id === prefixed) ? prefixed : model.id,
    );
    const scope = llm.getModelScope(modelId);
    if (!scope) throw new Error(`unknown model '${modelId}'`);
    const requestOptions = new ModelOptions().set(
      ReasoningField,
      thinkingLevel === "off" ? false : thinkingLevel,
    );
    if (options?.temperature !== undefined) requestOptions.set(TemperatureField, options.temperature);
    requestOptions.set(MaxTokensField, options?.maxTokens ?? model.maxTokens);
    const output = scope.get(ModelService).stream({
      messages: [
        ...getCurrentTools(context.messages).map((tool) =>
          AddToolMessage.create({ tool: fromPiTool(tool) }),
        ),
        ...context.messages.flatMap((message, index) => fromPiMessage(message, index)),
      ],
      options: requestOptions,
      usageSource: PiExtensionUsageSource.create(),
      signal: options?.signal,
    });
    const events = new PiEvents(
      () => undefined,
      () => undefined,
    );
    const published: AssistantMessageEvent[] = [];
    events.subscribe((event) => {
      if (event.type === "message_start" && event.message.role === "assistant") {
        published.push({ type: "start", partial: event.message });
      }
      if (event.type === "message_update") published.push(event.assistantMessageEvent);
    });
    events.startTurn(model);
    events.setRequestModel(model);
    await events.flushExtensionEvents();
    yield* published.splice(0);
    for await (const chunk of output) {
      if (chunk instanceof StreamFinishChunk) break;
      events.chunk(chunk);
      await events.flushExtensionEvents();
      yield* published.splice(0);
    }
    const response = await events.finishMessage(await output.result());
    await events.flushExtensionEvents();
    yield* published.splice(0);
    const [assistant] = toPiMessages([response.message]);
    if (assistant?.role !== "assistant")
      throw new Error("Native provider returned no assistant message");
    const message = { ...assistant, api: model.api, thinkingLevel };
    const { stopReason } = message;
    if (stopReason === "error" || stopReason === "aborted") {
      yield { type: "error", reason: stopReason, error: message };
    } else if (stopReason === "stop" || stopReason === "length" || stopReason === "toolUse") {
      yield { type: "done", reason: stopReason, message };
    } else {
      throw new Error(`Unexpected native provider stop reason: ${stopReason}`);
    }
  }
  return lazyStream(model, async () => stream(), undefined, options?.signal);
}

export function modelRequestOptions(settings: SettingsManager): ModelsSimpleStreamOptions {
  const retry = settings.getProviderRetrySettings();
  const idleTimeoutMs = settings.getHttpIdleTimeoutMs();
  return {
    transport: settings.getTransport(),
    thinkingBudgets: settings.getThinkingBudgets(),
    timeoutMs: retry.timeoutMs ?? (idleTimeoutMs === 0 ? 2_147_483_647 : idleTimeoutMs),
    websocketConnectTimeoutMs: settings.getWebSocketConnectTimeoutMs(),
    maxRetries: retry.maxRetries,
    maxRetryDelayMs: retry.maxRetryDelayMs,
  };
}

function fromPiEvent(event: AssistantMessageEvent): LlmChunk | undefined {
  switch (event.type) {
    case "text_start":
      return TextStartChunk.create({ index: event.contentIndex });
    case "text_delta":
      return TextDeltaChunk.create({ index: event.contentIndex, delta: event.delta });
    case "text_end":
      return TextEndChunk.create({
        index: event.contentIndex,
        block: TextBlock.create({ text: event.content }),
      });
    case "thinking_start":
      return ThinkingStartChunk.create({ index: event.contentIndex });
    case "thinking_delta":
      return ThinkingDeltaChunk.create({ index: event.contentIndex, delta: event.delta });
    case "thinking_end": {
      const block = event.partial.content[event.contentIndex];
      return ThinkingEndChunk.create({
        index: event.contentIndex,
        block: ThinkingBlock.create({
          thinking: event.content,
          signature: block?.type === "thinking" ? block.thinkingSignature : undefined,
        }),
      });
    }
    case "toolcall_start": {
      const block = event.partial.content[event.contentIndex];
      if (block?.type !== "toolCall") return undefined;
      return ToolCallStartChunk.create({ index: event.contentIndex, id: brand<ToolCallId>(block.id), name: block.name });
    }
    case "toolcall_delta":
      return ToolCallDeltaChunk.create({ index: event.contentIndex, delta: event.delta });
    case "toolcall_end": {
      const { id, name, arguments: args } = event.toolCall;
      return ToolCallEndChunk.create({
        index: event.contentIndex,
        block: ToolCallBlock.create({
          id: brand<ToolCallId>(id),
          name,
          arguments: JSON.stringify(args),
        }),
      });
    }
  }
  return undefined;
}

function streamModel(
  runtime: ModelRuntime,
  runner: ExtensionRunner,
  settings: SettingsManager,
  model: Model<Api>,
  request: ModelRequest,
  observeRequest?: (request: CacheWarmRequest) => void,
): LlmStream {
  const requestReasoning = request.options?.get(ReasoningField);
  const requested =
    typeof requestReasoning === "string"
      ? (requestReasoning as ModelThinkingLevel)
      : requestReasoning === false
        ? "off"
        : DEFAULT_THINKING_LEVEL;
  const level = clampThinkingLevel(model, requested);
  const reasoning: SimpleStreamOptions["reasoning"] = level === "off" ? undefined : level;
  const { systemPrompt, messages: remainingMessages } = projectSystemPrompt(request.messages, false);
  const declaredTools = new Map<string, FunctionToolDeclaration>();
  const wireMessages = remainingMessages.filter((message) => {
    if (message instanceof AddToolMessage) {
      if (message.tool instanceof FunctionToolDeclaration) {
        declaredTools.set(message.tool.name, message.tool);
      }
      return false;
    }
    if (message instanceof RemoveToolMessage) {
      declaredTools.delete(message.toolName);
      return false;
    }
    return true;
  });
  const context: PiContext = {
    systemPrompt,
    messages: convertToLlm(toPiMessages(wireMessages, { developerAsSystem: true })),
    tools:
      declaredTools.size > 0
        ? Array.from(declaredTools.values(), (tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters as Tool["parameters"],
            constrainedSampling: runner.getToolDefinition(tool.name)?.constrainedSampling,
          }))
        : undefined,
  };
  const options: ModelsSimpleStreamOptions = {
    ...modelRequestOptions(settings),
    signal: request.signal,
    temperature: request.options?.get(TemperatureField),
    maxTokens: request.options?.get(MaxTokensField),
    reasoning,
    transformHeaders: (headers) => runner.emitBeforeProviderHeaders(headers),
    onPayload: (payload) => runner.emitBeforeProviderRequest(payload),
    async onResponse({ status, headers }) {
      if (runner.hasHandlers("after_provider_response")) {
        await runner.emit({ type: "after_provider_response", status, headers });
      }
    },
    async onProviderStreamEvent(data, model) {
      if (runner.hasHandlers("provider_stream_event")) {
        await runner.emit({
          type: "provider_stream_event",
          data,
          provider: model.provider,
          api: model.api,
          model: model.id,
        });
      }
    },
  };
  const resultStream = runtime.streamSimple(model, context, options);
  observeRequest?.({ model, context, options });
  let result: ReturnType<LlmStream["result"]> | undefined;
  const collect = () =>
    (result ??= resultStream.result().then((message) => {
      const stop = message.stopReason;
      const error =
        stop === "length"
          ? MaxTokensErrorInfo.create({})
          : stop === "aborted"
            ? AbortedErrorInfo.create({})
            : stop === "error" || stop === "pending" || stop === "deferred"
              ? UnknownErrorInfo.create({
                  message: message.errorMessage ?? `Pi provider stopped with ${stop}`,
                })
              : undefined;
      const { input, output, cacheRead, cacheWrite } = message.usage;
      return {
        message: fromPiAssistant(
          isVirtualModel(model) ? message : { ...message, thinkingLevel: level },
        ),
        usage: new LlmUsage()
          .set(InputTokensField, input)
          .set(OutputTokensField, output)
          .set(CacheReadTokensField, cacheRead)
          .set(CacheWriteTokensField, cacheWrite),
        error,
      };
    }));
  return {
    result: collect,
    async *[Symbol.asyncIterator](): AsyncGenerator<LlmChunk> {
      yield StreamStartChunk.create();
      for await (const event of resultStream) {
        const chunk = fromPiEvent(event);
        if (chunk) yield chunk;
      }
      yield StreamFinishChunk.create({ response: await collect() });
    },
  };
}

export class PiModelProviders {
  private readonly nativeBridges = new Map<string, Provider>();
  private customModel?: Model<Api>;
  onRequest?: (request: CacheWarmRequest) => void;
  private state?: {
    readonly runtime: ModelRuntime;
    readonly runner: ExtensionRunner;
    readonly settings: SettingsManager;
    readonly available: () => readonly Model<Api>[];
  };

  private readonly nativeLlm: ModelProviderManager;

  constructor(nativeLlm: ModelProviderManager) {
    this.nativeLlm = nativeLlm;
  }

  registerNativeProviders(
    runtime: ModelRuntime,
    hasCredentials: (provider: string) => boolean,
  ): void {
    for (const [id] of this.nativeLlm.providers) {
      const existing = this.nativeBridges.get(id);
      if (existing) {
        runtime.registerNativeProvider(existing);
        continue;
      }
      const upstream = runtime.getProvider(id);
      const apiKey = upstream?.auth.apiKey;
      const bridge: Provider = {
        id,
        name: upstream?.name ?? id,
        getModels: () =>
          this.nativeLlm.models
            .filter((model) => model.provider === id && supportsNativePiModel(model))
            .map(toNativePiModel),
        auth: {
          apiKey: {
            name: apiKey?.name ?? "Harness API key",
            login: apiKey?.login?.bind(apiKey),
            resolve: async ({ credential }) => credential?.key
              ? { auth: { apiKey: credential.key }, source: "configured API key" }
              : hasCredentials(id) ? { auth: {}, source: "Harness" } : undefined,
          },
        },
        stream: (model, context, options) => streamNative(this.nativeLlm, model, context, options),
        streamSimple: (model, context, options) =>
          streamNative(this.nativeLlm, model, context, options),
      };
      this.nativeBridges.set(id, bridge);
      runtime.registerNativeProvider(bridge);
    }
  }

  restoreNativeProvider(runtime: ModelRuntime, id: string): void {
    const bridge = this.nativeBridges.get(id);
    if (bridge) runtime.registerNativeProvider(bridge);
  }

  overridesNative(providerId: ModelProviderId): boolean {
    const runtime = this.state?.runtime;
    const registered = runtime?.getRegisteredNativeProvider(providerId);
    return (
      runtime?.getRegisteredProviderConfig(providerId) !== undefined ||
      (registered !== undefined &&
        (registered !== this.nativeBridges.get(providerId) || runtime?.getProvider(providerId) !== registered))
    );
  }

  setRuntime(runtime: ModelRuntime, runner: ExtensionRunner, settings: SettingsManager): void {
    this.state = {
      runtime,
      runner,
      settings,
      available: runtime.getAvailableSnapshot.bind(runtime),
    };
  }

  get blockImages(): boolean {
    return this.state?.settings.getBlockImages() ?? false;
  }

  registerCustomModel(model: Model<Api>): void {
    this.customModel = model;
  }

  private modelsFor(providerId: ModelProviderId): readonly Model<Api>[] {
    const models = this.catalogModelsFor(providerId);
    const custom = this.customModel;
    return custom?.provider === providerId && this.state?.runtime.hasConfiguredAuth(providerId)
      ? [...models, custom]
      : models;
  }

  private catalogModelsFor(providerId: ModelProviderId): readonly Model<Api>[] {
    if (!this.state) return [];
    const { runtime, available } = this.state;
    if (this.overridesNative(providerId)) return runtime.getModels(providerId);
    if (this.nativeLlm.providers.has(providerId))
      return runtime.getModels(providerId).filter(isVirtualModel);
    return available().filter((model) => model.provider === providerId);
  }

  get models(): readonly LlmModelInfo[] {
    const ids = new Set([
      ...(this.state?.runtime.getRegisteredProviderIds() ?? []),
      ...(this.state?.available().map((model) => model.provider) ?? []),
    ]);
    return [...ids].flatMap((id) => this.modelsFor(brand<ModelProviderId>(id)).map(toHarnessModel));
  }

  knownModels(): readonly Model<Api>[] {
    return this.state?.runtime.getModels() ?? [];
  }

  canUseModel(model: LlmModelInfo): boolean {
    const piId = toPiModelId(model);
    return (
      supportsNativePiModel(model) ||
      this.modelsFor(model.provider).some(({ id }) => id === piId)
    );
  }

  toPiModel(model: LlmModelInfo): Model<Api> {
    const piId = toPiModelId(model);
    return (
      this.modelsFor(model.provider).find(({ id }) => id === piId) ?? toNativePiModel(model)
    );
  }

  getProvider(providerId: ModelProviderId): ModelProvider | undefined {
    if (!this.state) return undefined;
    const { runtime, runner, settings } = this.state;
    const observeRequest = this.onRequest;
    const models = this.modelsFor(providerId);
    if (models.length === 0) return undefined;
    const harnessModels = models.map(toHarnessModel);
    return new (class extends ModelProvider {
      readonly models = harnessModels;
      override setupModel(modelId: ModelId): void {
        useServices([
          [
            ModelService,
            createDescriptor(DelegatingModelService, modelId, {
              models: harnessModels,
              stream: (request) => {
                const model = models.find(
                  ({ id }) => id === request.model || `${providerId}/${id}` === request.model,
                );
                if (!model) throw new Error(`Model not found: ${providerId}/${request.model}`);
                return streamModel(runtime, runner, settings, model, request, observeRequest);
              },
            }),
          ],
        ]);
      }
    })();
  }
}

class DelegatingModelProvider extends ModelProvider {
  readonly #target: ModelProvider;

  constructor(target: ModelProvider) {
    super();
    this.#target = target;
  }

  get models(): readonly LlmModelInfo[] {
    return this.#target.models;
  }

  override setupModel(modelId: ModelId): void {
    this.#target.setupModel(modelId);
  }
}

export class PiLlmService extends ModelProviderManager {
  private readonly pi = inject(PiModelProviders);
  private readonly parent: ModelProviderManager;
  private readonly routeTurnRequest: (request: ModelRequest) => ModelRequest;

  readonly #piModelScopes = new Map<ModelId, Scope>();

  constructor(
    parent: ModelProviderManager,
    routeTurnRequest: (request: ModelRequest) => ModelRequest,
  ) {
    super();
    this.parent = parent;
    this.routeTurnRequest = routeTurnRequest;
  }

  override createModelScope(modelId: ModelId): Scope | undefined {
    const model = this.models.find((candidate) => candidate.id === modelId);
    if (model === undefined) return undefined;
    const child = this.currentScope.createChild();
    const provider = this.getScopedProvider(model.provider);
    if (provider !== undefined) {
      child.provide(ModelProvider, createDescriptor(DelegatingModelProvider, provider));
    }
    child.provide(ModelOptions);
    const self = this;
    class PiModelService extends ModelService {
      readonly #scopedOptions = optionalInject(ExtensibleFields);

      override get model(): LlmModelInfo | undefined {
        return self.models.find((candidate) => candidate.id === modelId);
      }
      override stream(request: ModelServiceRequest): LlmStream {
        const options =
          this.#scopedOptions === undefined
            ? request.options
            : request.options === undefined
              ? this.#scopedOptions
              : new ModelOptions({
                  ...ModelOptions.serialize(this.#scopedOptions),
                  ...ModelOptions.serialize(request.options),
                });
        return self.stream({ ...request, options, model: modelId });
      }
    }
    child.provide(ModelService, PiModelService);
    return child;
  }

  override getModelScope(modelId: ModelId): Scope | undefined {
    const cached = this.#piModelScopes.get(modelId);
    if (cached !== undefined && !cached.isDisposed) return cached;
    const child = this.createModelScope(modelId);
    if (child !== undefined) this.#piModelScopes.set(modelId, child);
    return child;
  }

  override get providers() {
    return this.parent.providers;
  }

  override get models(): readonly LlmModelInfo[] {
    const native = this.parent.models.filter((model) => !this.pi.overridesNative(model.provider));
    return [...native, ...this.pi.models];
  }

  protected override getScopedProvider(providerId: ModelProviderId): ModelProvider | undefined {
    const pi = this.pi.getProvider(providerId);
    const scope = this.parent.providers.get(providerId);
    const native = scope?.isDisposed === false ? scope.getOptional(ModelProvider) : undefined;
    if (!pi || !native || this.pi.overridesNative(providerId)) return pi ?? native;
    return new (class extends ModelProvider {
      readonly models = [...native.models, ...pi.models];
      override setupModel(modelId: ModelId): void {
        if (pi.models.some(({ id }) => id === modelId)) {
          pi.setupModel(modelId);
        } else {
          native.setupModel(modelId);
        }
      }
    })();
  }

  private stream(request: ModelRequest): LlmStream {
    request = this.routeTurnRequest(request);
    const send = (req: ModelRequest): LlmStream => {
      const scope = super.resolveModelScope(req.model);
      if (scope === undefined) {
        throw new Error(`unknown model '${req.model}'`);
      }
      return scope.get(ModelService).stream(req);
    };
    if (!this.pi.blockImages) return send(request);
    const omitted = "Image reading is disabled.";
    const messages = request.messages.map((message) => {
      if (
        !(message instanceof UserMessage || message instanceof ToolResultMessage) ||
        !message.content.some((block) => block instanceof ImageBlock)
      )
        return message;
      const content = message.content
        .map((block) => (block instanceof ImageBlock ? TextBlock.create({ text: omitted }) : block))
        .filter((block, index, blocks) => {
          const previous = blocks[index - 1];
          return !(
            block instanceof TextBlock &&
            block.text === omitted &&
            previous instanceof TextBlock &&
            previous.text === omitted
          );
        });
      return message instanceof ToolResultMessage
        ? ToolResultMessage.create({ ...message, content })
        : UserMessage.create({ ...message, content });
    });
    return send({ ...request, messages });
  }
}
