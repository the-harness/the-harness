import {
  normalizeContext,
  parseToolCallArguments,
  type AssistantMessage as WireAssistant,
  type Context,
  type ImageContent,
  type Model,
  type SimpleStreamOptions,
  type StreamFunction,
  type TextContent,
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
  AssistantMessage,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DeveloperMessage,
  FunctionToolDeclaration,
  ImageBlock,
  ImageModality,
  LlmProvider,
  retryLlmStream,
  SystemMessage,
  TextBlock,
  TextModality,
  ThinkingBlock,
  toLlmError,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  withStreamIdleTimeout,
  extractText,
  type ContentBlock,
  type LlmChunk,
  type LlmModelInfo,
  type LlmRequest,
  type LlmResponse,
  type LlmStream,
} from "@harness/llm";
import { AddToolMessage, projectToolUpdates, RemoveToolMessage } from "@harness/llm-tool-update";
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
const emptyUsage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...cost, total: 0 } };
const efforts = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const KEYLESS_STRIPPED_HEADERS = ["authorization", "x-api-key", "x-goog-api-key", "api-key"] as const;

function defaultReasoning(model: ConfiguredModel) {
  if (model.reasoning) {
    return model.defaultEffort ?? (model.efforts?.includes("medium") ? "medium" : model.efforts?.[0] ?? "medium");
  }
}

function startRequest<P extends ProviderProtocol>(model: Model<P>, context: TranscriptContext, options: SimpleStreamOptions) {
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

<<<<<<< HEAD
function supportsMidConvoDeveloper(model: Model<ProviderProtocol>): boolean {
  const compat = (model as { readonly compat?: { readonly supportsMidConvoSystemMessages?: boolean } })
    .compat;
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
      block.type === "text" ? { type: "text" as const, text: escapeReminderClose(block.text) } : block,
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

export function toContext(
  request: LlmRequest,
  model: Model<ProviderProtocol>,
  deferredToolNames?: ReadonlySet<string>,
): TranscriptContext {
  const timestamp = Date.now();
  const midConvoDeveloper = supportsMidConvoDeveloper(model);
  const messages: Context["messages"][number][] = [];
  let pendingToolsAdded: { name: string; description: string; parameters: Record<string, unknown> }[] = [];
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
      if (message.tool instanceof FunctionToolDeclaration) {
        pendingToolsAdded.push({
          name: message.tool.name,
          description: message.tool.description,
          parameters: message.tool.parameters,
        });
      }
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
      const sameProviderAndModel = message.provider === request.provider && message.model === request.model;
      if (replay?.role === "assistant" && replay.api === model.api &&
          replay.provider === model.provider && replay.model === model.id &&
          sameProviderAndModel) {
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
            if (block instanceof ThinkingBlock && sameProviderAndModel && (block.signature !== undefined || block.redacted)) {
              return [{
                type: "thinking",
                thinking: block.thinking,
                thinkingSignature: block.signature,
                redacted: block.redacted || undefined,
              }];
            }
            if (block instanceof ToolCallBlock) return [{
              type: "toolCall",
              id: block.id,
              name: block.name,
              ...parseToolCallArguments(block.arguments),
              thoughtSignature: block.thoughtSignature,
            }];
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
    tools: request.tools?.filter(
      (tool): tool is FunctionToolDeclaration =>
        tool instanceof FunctionToolDeclaration && !deferredToolNames?.has(tool.name),
    ).map(({ name, description, parameters }) => ({ name, description, parameters })),
  });
}

function toResponse(
  request: LlmRequest,
  result: WireAssistant,
  httpMeta: { readonly statusCode?: number; readonly headers?: Headers },
): LlmResponse {
  const content = result.content.map((block) => {
    switch (block.type) {
      case "text": return TextBlock.create({ text: block.text });
      case "thinking": return ThinkingBlock.create({
        thinking: block.thinking,
        signature: block.thinkingSignature,
        redacted: block.redacted,
      });
      case "toolCall": return ToolCallBlock.create({
        id: block.id,
        name: block.name,
        arguments: JSON.stringify(block.arguments),
        thoughtSignature: block.thoughtSignature,
      });
    }
  });
  const stop = result.stopReason;
  const stopReason = stop === "toolUse" ? "tool_calls" : stop === "length" ? "max_tokens"
    : stop === "stop" || stop === "aborted" ? stop : "error";
  return {
    message: AssistantMessage.create({ provider: request.provider, model: request.model, content, replayState: result }),
    usage: {
      inputTokens: result.usage.input,
      outputTokens: result.usage.output,
      cacheReadTokens: result.usage.cacheRead,
      cacheWriteTokens: result.usage.cacheWrite,
      totalTokens: result.usage.totalTokens,
    },
    stopReason,
    error: stop === "error" || stop === "pending" || stop === "deferred"
      ? toLlmError({
          message: result.errorMessage ?? "The provider did not finish the request.",
          statusCode: httpMeta.statusCode,
          headers: httpMeta.headers,
        })
      : undefined,
  };
}

export interface RuntimeProvider {
  readonly summary: ProviderSummary;
  readonly apiKey?: string;
  readonly catalog?: readonly ConfiguredModel[];
}

export class ConfiguredLlmProvider extends LlmProvider {
  private readonly availableModels = computed(() => {
    const runtime = this.state.value;
    if (!runtime) return [];
    const models = new Map(runtime.summary.models.map((model) => [model.id, model]));
    for (const remote of runtime.catalog ?? []) {
      const override = models.get(remote.id);
      models.set(remote.id, override ? {
        ...remote,
        ...override,
        name: override.name || remote.name,
        protocolOverride: override.protocolOverride ?? remote.protocolOverride,
        supportsToolCalls: override.supportsToolCalls ?? remote.supportsToolCalls,
      } : remote);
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
    if (!providerId) return [];
    return this.availableModels.value.map((model) => ({
      id: `${providerId}/${model.id}`,
      provider: providerId,
      name: model.name || model.id,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      supportsToolCalls: model.supportsToolCalls,
      systemPromptUpdate: model.systemPromptUpdate,
      toolUpdate: model.toolUpdate,
      reasoning: model.reasoning ? model.efforts ?? ["off", ...efforts] : false,
      defaultReasoning: defaultReasoning(model),
      inputModalities: model.vision ? [TextModality.create(), ImageModality.create()] : [TextModality.create()],
      outputModalities: [TextModality.create()],
    }));
  }

  stream(request: LlmRequest): LlmStream {
    const current = this.state.value;
    if (!current) throw new Error("Provider is no longer configured.");
    const config = current.summary;
    const entry = this.availableModels.value.find((model) => `${config.id}/${model.id}` === request.model);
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
    const requested = projected.reasoning ?? defaultReasoning(entry);
    const reasoning = efforts.find((effort) => effort === requested);
    const key = current.apiKey;
    const context = toContext(projected, model, deferredToolNames);
    return retryLlmStream(
      () => this.streamAttempt(projected, model, context, reasoning, key),
      { signal: projected.signal, provider: projected.provider, model: projected.model },
    );
  }

  private streamAttempt(
    request: LlmRequest,
    model: Model<ProviderProtocol>,
    context: TranscriptContext,
    reasoning: SimpleStreamOptions["reasoning"],
    key: string | undefined,
  ): LlmStream {
    // Vertex and Bedrock fall back to ADC / AWS SigV4 when apiKey is omitted, whereas HTTP+key adapters require a placeholder.
    const usesNativeCredentialChain = model.api === "google-vertex" || model.api === "bedrock-converse-stream";
    const apiKey = key || (usesNativeCredentialChain ? undefined : "harness-keyless");
    let statusCode: number | undefined;
    let headers: Headers | undefined;
    const stream = startRequest(model, context, {
      apiKey,
      reasoning,
      maxTokens: request.maxTokens ?? model.maxTokens,
      temperature: request.temperature,
      sessionId: request.sessionId,
      signal: request.signal,
      transport: "sse",
      maxRetries: 0,
      timeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      onResponse(response) {
        statusCode = response.status;
        headers = new Headers(response.headers);
      },
      async fetch(input, init) {
        const reqHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (!key) {
          for (const name of KEYLESS_STRIPPED_HEADERS) reqHeaders.delete(name);
        }
        const response = await fetch(input, { ...init, headers: reqHeaders, redirect: "error" });
        statusCode = response.status;
        headers = response.headers;
        return withStreamIdleTimeout(response, DEFAULT_STREAM_IDLE_TIMEOUT_MS, init?.signal ?? request.signal);
      },
    });
    let result: Promise<LlmResponse> | undefined;
    const collect = () => result ??= stream.result().then((response) => toResponse(request, response, { statusCode, headers }));
    return {
      result: collect,
      async *[Symbol.asyncIterator](): AsyncGenerator<LlmChunk> {
        for await (const event of stream) {
          switch (event.type) {
            case "text_delta":
            case "thinking_delta":
              yield { type: event.type, delta: event.delta };
              break;
            case "toolcall_start": {
              const block = event.partial.content[event.contentIndex];
              if (block?.type === "toolCall") yield { type: "tool_call_start", id: block.id, name: block.name };
              break;
            }
            case "toolcall_delta": {
              const block = event.partial.content[event.contentIndex];
              if (block?.type === "toolCall") yield { type: "tool_call_delta", id: block.id, delta: event.delta };
              break;
            }
            case "toolcall_end": {
              const { id, name, arguments: args } = event.toolCall;
              yield { type: "tool_call_end", id, name, arguments: JSON.stringify(args) };
              break;
            }
          }
        }
        yield { type: "finish", response: await collect() };
      },
    };
  }
}
