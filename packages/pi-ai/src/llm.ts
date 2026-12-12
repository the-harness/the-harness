import {
  normalizeContext,
  parseToolCallArguments,
  type AssistantMessage as WireAssistant,
  type AssistantMessageEvent,
  type ConstrainedSamplingConfig,
  type Context,
  type ImageContent,
  type Model,
  type SimpleStreamOptions,
  type StreamFunction,
  type TextContent,
  type Tool as PiTool,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import { streamSimple as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as streamAzureResponses } from "@earendil-works/pi-ai/api/azure-openai-responses";
import { streamSimple as streamBedrock } from "@earendil-works/pi-ai/api/bedrock-converse-stream";
import { streamSimple as streamGemini } from "@earendil-works/pi-ai/api/google-generative-ai";
import { streamSimple as streamVertex } from "@earendil-works/pi-ai/api/google-vertex";
import { streamSimple as streamMistral } from "@earendil-works/pi-ai/api/mistral-conversations";
import { streamSimple as streamCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as streamResponses } from "@earendil-works/pi-ai/api/openai-responses";
import {
  AbortedErrorInfo,
  AssistantMessage,
  ContextOverflowErrorInfo,
  DeveloperMessage,
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  ImageBlock,
  LlmError,
  MaxTokensErrorInfo,
  StreamFinishChunk,
  StreamStartChunk,
  SystemMessage,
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
  extractText,
  type ContentBlock,
  type LlmChunk,
  type LlmResponse,
  type LlmStream,
  type ToolDeclaration,
} from "@harness/llm";
import {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  retryLlmStream,
  toLlmError,
  withStreamIdleTimeout,
} from "@harness/llm-retry";
import { brand } from "@harness/brand";
import { createDescriptor, useServices } from "@harness/di";
import {
  ImageModality,
  LlmModelInfo,
  MaxTokensField,
  ModelAsyncToolsField,
  ModelContextWindowField,
  ModelInputModalitiesField,
  ModelMaxTokensField,
  ModelOutputModalitiesField,
  ModelService,
  ModelSupportsToolCallsField,
  TemperatureField,
  TextModality,
  type ModelId,
} from "@harness/model";
import {
  DelegatingModelService,
  ModelProvider,
  ModelSystemPromptUpdateField,
  type ModelRequest,
} from "@harness/model-provider";
import { ReasoningCapabilityField, ReasoningField } from "@harness/model-selection";
import {
  AddToolMessage,
  ModelToolUpdateField,
  projectToolUpdates,
  RemoveToolMessage,
} from "@harness/llm-tool-update";
import { computed, type ShallowRef } from "reactivity";
import { requestBaseUrl } from "./catalog.ts";
import type { ConfiguredModel, ProviderProtocol, ProviderSummary } from "./contract.ts";

const adapters = {
  "openai-completions": streamCompletions,
  "openai-responses": streamResponses,
  "anthropic-messages": streamAnthropic,
  "azure-openai-responses": streamAzureResponses,
  "google-generative-ai": streamGemini,
  "google-vertex": streamVertex,
  "bedrock-converse-stream": streamBedrock,
  "mistral-conversations": streamMistral,
} satisfies { [P in ProviderProtocol]: StreamFunction<P, SimpleStreamOptions> };

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const emptyUsage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { ...cost, total: 0 },
};
const efforts = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const KEYLESS_STRIPPED_HEADERS = [
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "api-key",
] as const;

function defaultReasoning(model: ConfiguredModel) {
  if (model.reasoning) {
    return (
      model.defaultEffort ??
      (model.efforts?.includes("medium") ? "medium" : (model.efforts?.[0] ?? "medium"))
    );
  }
}

function startRequest<P extends ProviderProtocol>(
  model: Model<P>,
  context: TranscriptContext,
  options: SimpleStreamOptions,
) {
  const stream = adapters[model.api] as StreamFunction<P, SimpleStreamOptions>;
  return stream(model, context, options);
}

function inputContent(blocks: readonly ContentBlock[]): (TextContent | ImageContent)[] {
  return blocks.flatMap<TextContent | ImageContent>((block) => {
    if (block instanceof TextBlock) return [{ type: "text", text: block.text }];
    if (block instanceof ImageBlock) {
      const data = block.data ?? block.url?.match(/^data:[^;]+;base64,(.+)$/s)?.[1];
      if (data) return [{ type: "image", data, mimeType: block.mimeType }];
    }
    throw new Error("The selected provider cannot send this attachment.");
  });
}

function supportsMidConvoDeveloper(model: Model<ProviderProtocol>): boolean {
  const compat = (
    model as { readonly compat?: { readonly supportsMidConvoSystemMessages?: boolean } }
  ).compat;
  return compat?.supportsMidConvoSystemMessages === true;
}

function escapeReminderClose(text: string): string {
  return text.replace(/<\/system-reminder\s*>/gi, (tag) => `<\\${tag.slice(1)}`);
}

function toDeveloperUserContent(blocks: readonly ContentBlock[]): (TextContent | ImageContent)[] {
  const converted = inputContent(blocks);
  if (converted.length === 0) return [];
  return [
    { type: "text", text: "<system-reminder>" },
    ...converted.map((block) =>
      block.type === "text"
        ? { type: "text" as const, text: escapeReminderClose(block.text) }
        : block,
    ),
    { type: "text", text: "</system-reminder>" },
  ];
}

function resolveModelCompat(
  api: ProviderProtocol,
  entry: ConfiguredModel,
): Model<ProviderProtocol>["compat"] {
  const toolUpdate = entry.toolUpdate;
  const midConvoSystem = entry.systemPromptUpdate === "in-history" || toolUpdate !== undefined;
  if (!midConvoSystem && toolUpdate === undefined) return undefined;
  if (api === "anthropic-messages") {
    return {
      ...(midConvoSystem ? { supportsMidConvoSystemMessages: true } : {}),
      ...(toolUpdate === "in-history" ? { supportsMidConvoToolChanges: true } : {}),
    } as Model<ProviderProtocol>["compat"];
  }
  if (api === "openai-responses" || api === "azure-openai-responses") {
    return {
      ...(midConvoSystem ? { supportsMidConvoSystemMessages: true } : {}),
      ...(toolUpdate === "addition-only" ? { supportsAdditionalTools: true } : {}),
    } as Model<ProviderProtocol>["compat"];
  }
  if (api === "openai-completions") {
    return {
      ...(midConvoSystem ? { supportsMidConvoSystemMessages: true } : {}),
      ...(toolUpdate === "addition-only" ? { supportsMidConvoToolAdditions: true } : {}),
    } as Model<ProviderProtocol>["compat"];
  }
  return undefined;
}

const FREEFORM_TOOL_PARAMETERS = {
  type: "object",
  properties: { input: { type: "string" } },
  required: ["input"],
  additionalProperties: false,
} as const;

const FREEFORM_GRAMMAR_FORMATS: Readonly<Record<string, "openai_lark" | "openai_regex">> = {
  lark: "openai_lark",
  regex: "openai_regex",
};

function toPiConstrainedSampling(
  tool: FreeformToolDeclaration,
): ConstrainedSamplingConfig | undefined {
  const syntax = tool.grammar?.syntax;
  const format = syntax === undefined ? undefined : FREEFORM_GRAMMAR_FORMATS[syntax];
  if (tool.grammar === undefined || format === undefined) return undefined;
  return { type: "grammar", variants: { [format]: tool.grammar.definition } };
}

function toPiTool(tool: ToolDeclaration): PiTool | undefined {
  if (tool instanceof FunctionToolDeclaration) {
    return {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    };
  }
  if (tool instanceof FreeformToolDeclaration) {
    const constrainedSampling = toPiConstrainedSampling(tool);
    return {
      name: tool.name,
      description: tool.description,
      parameters: FREEFORM_TOOL_PARAMETERS,
      ...(constrainedSampling !== undefined ? { constrainedSampling } : {}),
    };
  }
  return undefined;
}

function collectFreeformToolNames(request: ModelRequest): Set<string> {
  const names = new Set<string>();
  for (const tool of request.tools ?? []) {
    if (tool instanceof FreeformToolDeclaration) names.add(tool.name);
  }
  for (const message of request.messages) {
    if (message instanceof AddToolMessage) {
      if (message.tool instanceof FreeformToolDeclaration) names.add(message.tool.name);
      else names.delete(message.tool.name);
    }
  }
  return names;
}

function unwrapFreeformArguments(
  name: string,
  args: Record<string, unknown>,
  freeformToolNames: ReadonlySet<string>,
): string {
  if (freeformToolNames.has(name) && typeof args.input === "string") {
    return args.input;
  }
  return JSON.stringify(args);
}

function collectRunningToolResultOccurrences(request: ModelRequest): Set<string> {
  const counts = new Map<string, number>();
  const running = new Set<string>();
  for (const message of request.messages) {
    if (!(message instanceof ToolResultMessage)) continue;
    const idx = counts.get(message.toolCallId) ?? 0;
    counts.set(message.toolCallId, idx + 1);
    if (message.pending === true) {
      running.add(`${message.toolCallId}#${idx}`);
    }
  }
  return running;
}

function applyAnthropicAsyncToolsPayload(
  payload: unknown,
  runningOccurrences: ReadonlySet<string>,
): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const record = payload as Record<string, unknown>;
  if (runningOccurrences.size === 0) return payload;

  const messages = record["messages"];
  if (Array.isArray(messages)) {
    const counts = new Map<string, number>();
    for (const msg of messages) {
      if (typeof msg !== "object" || msg === null) continue;
      const m = msg as Record<string, unknown>;
      if (m["role"] !== "user" || !Array.isArray(m["content"])) continue;
      for (const block of m["content"]) {
        if (typeof block !== "object" || block === null) continue;
        const b = block as Record<string, unknown>;
        if (b["type"] !== "tool_result" || typeof b["tool_use_id"] !== "string") continue;
        const id = b["tool_use_id"];
        const idx = counts.get(id) ?? 0;
        counts.set(id, idx + 1);
        if (runningOccurrences.has(`${id}#${idx}`)) {
          b["status"] = "running";
        }
      }
    }
  }

  const tools = record["tools"];
  if (Array.isArray(tools)) {
    const hasWait = tools.some(
      (t) => typeof t === "object" && t !== null && (t as Record<string, unknown>)["name"] === "wait",
    );
    if (!hasWait) {
      tools.push({ type: "wait_20261101", name: "wait" });
    }
  }
  return payload;
}

export function toContext(
  request: ModelRequest,
  model: Model<ProviderProtocol>,
  deferredToolNames?: ReadonlySet<string>,
  freeformToolNames: ReadonlySet<string> = collectFreeformToolNames(request),
): TranscriptContext {
  const timestamp = Date.now();
  const midConvoDeveloper = supportsMidConvoDeveloper(model);
  const messages: Context["messages"][number][] = [];
  let pendingToolsAdded: PiTool[] = [];
  let pendingToolsRemoved: { name: string }[] = [];

  const flushToolChanges = () => {
    if (pendingToolsAdded.length === 0 && pendingToolsRemoved.length === 0) return;
    messages.push({
      role: "system",
      content: "",
      ...(pendingToolsAdded.length > 0 ? { toolsAdded: pendingToolsAdded } : {}),
      ...(pendingToolsRemoved.length > 0 ? { toolsRemoved: pendingToolsRemoved } : {}),
      timestamp,
    });
    pendingToolsAdded = [];
    pendingToolsRemoved = [];
  };

  for (const message of request.messages) {
    if (message instanceof AddToolMessage) {
      const piTool = toPiTool(message.tool);
      if (piTool !== undefined) pendingToolsAdded.push(piTool);
      continue;
    }
    if (message instanceof RemoveToolMessage) {
      pendingToolsRemoved.push({ name: message.toolName });
      continue;
    }
    flushToolChanges();
    if (message instanceof UserMessage) {
      messages.push({ role: "user", content: inputContent(message.content), timestamp });
    } else if (message instanceof ToolResultMessage) {
      messages.push({
        role: "toolResult",
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        isError: message.isError ?? false,
        content: inputContent(message.content),
        timestamp,
      });
    } else if (message instanceof SystemMessage) {
      messages.push({ role: "system", content: extractText(message.content), timestamp });
    } else if (message instanceof DeveloperMessage) {
      if (midConvoDeveloper) {
        messages.push({ role: "system", content: extractText(message.content), timestamp });
      } else {
        const content = toDeveloperUserContent(message.content);
        if (content.length > 0) messages.push({ role: "user", content, timestamp });
      }
    } else if (message instanceof AssistantMessage) {
      const replay = message.replayState as WireAssistant | undefined;
      const sameProviderAndModel =
        message.provider === model.provider && message.model === request.model;
      if (
        replay?.role === "assistant" &&
        replay.api === model.api &&
        replay.provider === model.provider &&
        replay.model === model.id &&
        sameProviderAndModel
      ) {
        messages.push(replay);
      } else {
        messages.push({
          role: "assistant",
          provider: message.provider,
          model: message.model,
          api: "harness",
          timestamp,
          stopReason: "stop",
          usage: emptyUsage,
          content: message.content.flatMap<WireAssistant["content"][number]>((block) => {
            if (block instanceof TextBlock) return [{ type: "text", text: block.text }];
            if (
              block instanceof ThinkingBlock &&
              sameProviderAndModel &&
              (block.signature !== undefined || block.redacted)
            ) {
              return [
                {
                  type: "thinking",
                  thinking: block.thinking,
                  thinkingSignature: block.signature,
                  redacted: block.redacted || undefined,
                },
              ];
            }
            if (block instanceof ToolCallBlock)
              return [
                {
                  type: "toolCall",
                  id: block.id,
                  name: block.name,
                  ...(freeformToolNames.has(block.name)
                    ? { arguments: { input: block.arguments } }
                    : parseToolCallArguments(block.arguments)),
                  thoughtSignature: block.thoughtSignature,
                },
              ];
            return [];
          }),
        });
      }
    }
  }
  flushToolChanges();
  return normalizeContext({
    systemPrompt: request.systemPrompt,
    messages,
    tools: request.tools?.flatMap((tool) => {
      if (deferredToolNames?.has(tool.name)) return [];
      const piTool = toPiTool(tool);
      return piTool !== undefined ? [piTool] : [];
    }),
  });
}

function fromPiEvent(
  event: AssistantMessageEvent,
  freeformToolNames: ReadonlySet<string>,
): LlmChunk | undefined {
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
        redacted: block?.type === "thinking" ? block.redacted : undefined,
        }),
      });
    }
    case "toolcall_start": {
      const block = event.partial.content[event.contentIndex];
      if (block?.type !== "toolCall") return undefined;
      return ToolCallStartChunk.create({ index: event.contentIndex, id: block.id, name: block.name });
    }
    case "toolcall_delta":
      return ToolCallDeltaChunk.create({ index: event.contentIndex, delta: event.delta });
    case "toolcall_end": {
      const { id, name, arguments: args, thoughtSignature } = event.toolCall;
      return ToolCallEndChunk.create({
        index: event.contentIndex,
        block: ToolCallBlock.create({
          id,
          name,
          arguments: unwrapFreeformArguments(name, args, freeformToolNames),
          thoughtSignature,
        }),
      });
    }
  }
  return undefined;
}

function toResponse(
  provider: string,
  request: ModelRequest,
  result: WireAssistant,
  httpMeta: { readonly statusCode?: number; readonly headers?: Headers },
  freeformToolNames: ReadonlySet<string>,
): LlmResponse {
  const content = result.content.map((block) => {
    switch (block.type) {
      case "text":
        return TextBlock.create({ text: block.text });
      case "thinking":
        return ThinkingBlock.create({
          thinking: block.thinking,
          signature: block.thinkingSignature,
          redacted: block.redacted,
        });
      case "toolCall":
        return ToolCallBlock.create({
          id: block.id,
          name: block.name,
          arguments: unwrapFreeformArguments(block.name, block.arguments, freeformToolNames),
          thoughtSignature: block.thoughtSignature,
        });
    }
  });
  const stop = result.stopReason;
  const isEmpty = stop === "stop" && content.length === 0;
  const CONTEXT_OVERFLOW_PATTERNS = [
    /context[_\s-]?length/i,
    /context[_\s-]?window/i,
    /maximum context/i,
    /prompt is too long/i,
    /too many tokens/i,
    /token limit/i,
  ];

  function classifyProviderError(
    message: string,
    httpMeta: { readonly statusCode?: number; readonly headers?: Headers },
  ) {
    if (CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message))) {
      return ContextOverflowErrorInfo.create({ message });
    }
    return toLlmError({
      message,
      statusCode: httpMeta.statusCode,
      headers: httpMeta.headers,
    }).info;
  }

  const error =
    stop === "toolUse" || (stop === "stop" && !isEmpty)
      ? undefined
      : stop === "length"
        ? MaxTokensErrorInfo.create({})
        : stop === "aborted"
          ? AbortedErrorInfo.create({})
          : isEmpty
            ? UnknownErrorInfo.create({
                message: "Provider returned an empty response.",
                retry: {},
              })
            : classifyProviderError(
                result.errorMessage ?? "The provider did not finish the request.",
                httpMeta,
              );
  return {
    message: AssistantMessage.create({
      provider,
      model: request.model,
      content,
      replayState: result,
    }),
    usage: {
      inputTokens: result.usage.input,
      outputTokens: result.usage.output,
      cacheReadTokens: result.usage.cacheRead,
      cacheWriteTokens: result.usage.cacheWrite,
      totalTokens: result.usage.totalTokens,
    },
    error,
  };
}

export interface RuntimeProvider {
  readonly summary: ProviderSummary;
  readonly apiKey?: string;
  readonly catalog?: readonly ConfiguredModel[];
}

export class ConfiguredLlmProvider extends ModelProvider {
  private readonly availableModels = computed(() => {
    const runtime = this.state.value;
    if (!runtime) return [];
    const models = new Map(runtime.summary.models.map((model) => [model.id, model]));
    for (const remote of runtime.catalog ?? []) {
      const override = models.get(remote.id);
      models.set(
        remote.id,
        override
          ? {
              ...remote,
              ...override,
              name: override.name || remote.name,
              protocolOverride: override.protocolOverride ?? remote.protocolOverride,
              supportsToolCalls: override.supportsToolCalls ?? remote.supportsToolCalls,
            }
          : remote,
      );
    }
    return [...models.values()];
  });

  private readonly state: ShallowRef<RuntimeProvider | undefined>;

  constructor(state: ShallowRef<RuntimeProvider | undefined>) {
    super();
    this.state = state;
  }

  get models(): readonly LlmModelInfo[] {
    const providerId = this.state.value?.summary.id;
    const providerProtocol = this.state.value?.summary.protocol;
    if (!providerId || !providerProtocol) return [];
    return this.availableModels.value.map((model) => {
      const info = LlmModelInfo.create({
        id: brand<ModelId>(`${providerId}/${model.id}`),
        provider: providerId,
        name: model.name || model.id,
      })
        .set(ModelContextWindowField, model.contextWindow)
        .set(ModelMaxTokensField, model.maxTokens)
        .set(
          ModelInputModalitiesField,
          model.vision ? [TextModality.create(), ImageModality.create()] : [TextModality.create()],
        )
        .set(ModelOutputModalitiesField, [TextModality.create()])
        .set(ReasoningCapabilityField, {
          supported: model.reasoning ? (model.efforts ?? ["off", ...efforts]) : false,
          default: defaultReasoning(model),
        });
      if (model.supportsToolCalls !== undefined)
        info.set(ModelSupportsToolCallsField, model.supportsToolCalls);
      const api = model.protocolOverride ?? providerProtocol;
      const asyncTools =
        model.asyncTools ?? (api === "openai-responses" || api === "azure-openai-responses");
      if (asyncTools) info.set(ModelAsyncToolsField, true);
      if (model.systemPromptUpdate !== undefined)
        info.set(ModelSystemPromptUpdateField, model.systemPromptUpdate);
      if (model.toolUpdate !== undefined) info.set(ModelToolUpdateField, model.toolUpdate);
      return info;
    });
  }

  override setupModel(modelId: ModelId): void {
    useServices([
      [
        ModelService,
        createDescriptor(DelegatingModelService, modelId, {
          models: this.models,
          stream: (request) => this.streamRequest(request),
        }),
      ],
    ]);
  }

  private streamRequest(request: ModelRequest): LlmStream {
    const current = this.state.value;
    if (!current) throw new Error("Provider is no longer configured.");
    const config = current.summary;
    const entry = this.availableModels.value.find(
      (model) => `${config.id}/${model.id}` === request.model,
    );
    if (!entry) throw new Error(`Model '${request.model}' is no longer configured.`);
    const api = entry.protocolOverride ?? config.protocol;
    const compat = resolveModelCompat(api, entry);
    const model: Model<ProviderProtocol> = {
      id: entry.id,
      name: entry.name || entry.id,
      provider: config.id,
      api,
      baseUrl: requestBaseUrl(api, config.baseUrl),
      input: entry.vision ? ["text", "image"] : ["text"],
      reasoning: entry.reasoning,
      contextWindow: entry.contextWindow,
      maxTokens: entry.maxTokens,
      cost,
      ...(compat !== undefined ? { compat } : {}),
    };
    const { request: projected, deferredToolNames } = projectToolUpdates(request, entry.toolUpdate);
    const requested = projected.options?.get(ReasoningField) ?? defaultReasoning(entry);
    const reasoning = efforts.find((effort) => effort === requested);
    const key = current.apiKey;
    const freeformToolNames = collectFreeformToolNames(projected);
    const context = toContext(projected, model, deferredToolNames, freeformToolNames);
    const asyncTools =
      entry.asyncTools ?? (api === "openai-responses" || api === "azure-openai-responses");
    return retryLlmStream(
      () => this.streamAttempt(projected, model, context, reasoning, key, freeformToolNames, asyncTools),
      {
        signal: projected.signal,
        provider: config.id,
        model: projected.model,
      },
    );
  }

  private streamAttempt(
    request: ModelRequest,
    model: Model<ProviderProtocol>,
    context: TranscriptContext,
    reasoning: SimpleStreamOptions["reasoning"],
    key: string | undefined,
    freeformToolNames: ReadonlySet<string>,
    asyncTools: boolean,
  ): LlmStream {
    // Vertex and Bedrock fall back to ADC / AWS SigV4 when apiKey is omitted, whereas HTTP+key adapters require a placeholder.
    const usesNativeCredentialChain =
      model.api === "google-vertex" || model.api === "bedrock-converse-stream";
    const apiKey = key || (usesNativeCredentialChain ? undefined : "harness-keyless");
    const runningOccurrences =
      model.api === "anthropic-messages" && asyncTools
        ? collectRunningToolResultOccurrences(request)
        : new Set<string>();
    let statusCode: number | undefined;
    let headers: Headers | undefined;
    const stream = startRequest(model, context, {
      apiKey,
      reasoning,
      maxTokens: request.options?.get(MaxTokensField) ?? model.maxTokens,
      temperature: request.options?.get(TemperatureField),
      sessionId: request.sessionId,
      signal: request.signal,
      transport: "sse",
      maxRetries: 0,
      timeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      onPayload(payload) {
        if (model.api === "anthropic-messages" && asyncTools) {
          return applyAnthropicAsyncToolsPayload(payload, runningOccurrences);
        }
        return payload;
      },
      onResponse(response) {
        statusCode = response.status;
        headers = new Headers(response.headers);
      },
      async fetch(input, init) {
        const reqHeaders = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        if (!key) {
          for (const name of KEYLESS_STRIPPED_HEADERS) reqHeaders.delete(name);
        }
        const response = await fetch(input, { ...init, headers: reqHeaders, redirect: "error" });
        statusCode = response.status;
        headers = response.headers;
        return withStreamIdleTimeout(
          response,
          DEFAULT_STREAM_IDLE_TIMEOUT_MS,
          init?.signal ?? request.signal,
        );
      },
    });
    let result: Promise<LlmResponse> | undefined;
    const collect = () =>
      (result ??= stream
        .result()
        .then((response) =>
          toResponse(model.provider, request, response, { statusCode, headers }, freeformToolNames),
        ));
    return {
      result: collect,
      async *[Symbol.asyncIterator](): AsyncGenerator<LlmChunk> {
        yield StreamStartChunk.create();
        for await (const event of stream) {
          const chunk = fromPiEvent(event, freeformToolNames);
          if (chunk) yield chunk;
        }
        yield StreamFinishChunk.create({ response: await collect() });
      },
    };
  }
}
