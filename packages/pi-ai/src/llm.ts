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
import { brand } from "@harness/brand";
import {
  AbortedErrorInfo,
  AssistantMessage,
  CacheReadTokensField,
  CacheWriteTokensField,
  ContextOverflowErrorInfo,
  DeveloperMessage,
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  ImageBlock,
  ImagePayloadErrorInfo,
  InputTokensField,
  LlmError,
  LlmUsage,
  MaxTokensErrorInfo,
  MessageMeta,
  OutputTokensField,
  ReasoningTokensField,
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
  projectPendingToolResults,
  type ContentBlock,
  type LlmChunk,
  type LlmResponse,
  type LlmStream,
  type ToolCallId,
  type ToolDeclaration,
} from "@harness/llm";
import {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  requestWithImageBudget,
  toLlmError,
  withStreamIdleTimeout,
} from "@harness/llm-retry";
import { createDescriptor, useServices } from "@harness/di";
import {
  ImageModality,
  LlmModelInfo,
  MaxTokensField,
  ModelAsyncToolsField,
  ModelContextWindowField,
  ModelFreeformSyntaxesField,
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
  type ModelRequest,
} from "@harness/model-provider";
import { ModelSystemPromptUpdateField, projectSystemPrompt } from "@harness/llm-system-prompt";
import { ReasoningCapabilityField, ReasoningField } from "@harness/model-selection";
import {
  AddToolMessage,
  ModelToolUpdateField,
  projectToolUpdates,
  RemoveToolMessage,
} from "@harness/llm-tool-update";
import { computed, type ShallowRef } from "reactivity";
import { z } from "zod";
import { requestBaseUrl } from "./catalog.ts";
import type { ConfiguredModel, ProviderProtocol, ProviderSummary } from "./contract.ts";

const WireAssistantField = MessageMeta.defineField(
  "core:pi-ai:wire-assistant",
  z.custom<WireAssistant>((value) => typeof value === "object" && value !== null),
);

export const ProviderReportedCostField = LlmUsage.defineField(
  "core:pi-ai:provider-reported-cost",
  z.object({
    amount: z.number(),
    currency: z.string(),
  }),
);

// Anthropic relay double-counted cache heuristic ratios (ported from magpie's cache_in_input.go).
const CACHE_MOST_NUM = 3;
const CACHE_MOST_DEN = 4;
const ESTIMATE_SLACK_NUM = 6;
const ESTIMATE_SLACK_DEN = 5;
const IMAGE_TOKEN_ESTIMATE = 1600;

function estimateContextTokens(context: TranscriptContext, request: ModelRequest): number {
  let chars = request.systemPrompt?.length ?? 0;
  let images = 0;
  for (const tool of request.tools ?? []) {
    chars += tool.name.length + tool.description.length;
    if (tool instanceof FunctionToolDeclaration) {
      chars += JSON.stringify(tool.parameters).length;
    }
  }
  for (const msg of context.messages) {
    if (typeof msg.content === "string") {
      chars += msg.content.length;
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === "text") chars += part.text.length;
        else if (part.type === "thinking") chars += part.thinking.length;
        else if (part.type === "toolCall") chars += part.name.length + JSON.stringify(part.arguments).length;
        else if (part.type === "image") images += 1;
      }
    }
  }
  return Math.ceil(chars / 4) + images * IMAGE_TOKEN_ESTIMATE;
}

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
  if (!model.reasoning) return undefined;
  if (model.defaultEffort !== undefined) return model.defaultEffort;
  if (model.efforts === undefined) return "high";
  const enabled = model.efforts.filter((effort) => effort !== "off");
  if (enabled.includes("high")) return "high";
  if (enabled.includes("medium")) return "medium";
  if (enabled.length > 0) return enabled[Math.floor(enabled.length / 2)];
  return model.efforts[0];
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

function resolveSupportedFreeformSyntaxes(
  api: ProviderProtocol,
  entry: ConfiguredModel,
): ReadonlySet<string> {
  if (
    api !== "openai-responses" &&
    api !== "azure-openai-responses" &&
    api !== "openai-completions"
  ) {
    return new Set();
  }
  return new Set((entry.freeformSyntaxes ?? []).filter((s) => s in FREEFORM_GRAMMAR_FORMATS));
}

function resolveModelCompat(
  api: ProviderProtocol,
  entry: ConfiguredModel,
): Model<ProviderProtocol>["compat"] {
  const toolUpdate = entry.toolUpdate;
  const midConvoSystem = entry.systemPromptUpdate === "in-history" || toolUpdate !== undefined;
  const supportsGrammar = resolveSupportedFreeformSyntaxes(api, entry).size > 0;
  if (!midConvoSystem && toolUpdate === undefined && !supportsGrammar) return undefined;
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
      ...(supportsGrammar ? { supportsOpenAIGrammarTools: true } : {}),
    } as Model<ProviderProtocol>["compat"];
  }
  if (api === "openai-completions") {
    return {
      ...(midConvoSystem ? { supportsMidConvoSystemMessages: true } : {}),
      ...(toolUpdate === "addition-only" ? { supportsMidConvoToolAdditions: true } : {}),
      ...(supportsGrammar ? { supportsOpenAIGrammarTools: true } : {}),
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
  supportedFreeformSyntaxes: ReadonlySet<string>,
): ConstrainedSamplingConfig | undefined {
  const syntax = tool.grammar?.syntax;
  const format =
    syntax === undefined || !supportedFreeformSyntaxes.has(syntax)
      ? undefined
      : FREEFORM_GRAMMAR_FORMATS[syntax];
  if (tool.grammar === undefined || format === undefined) return undefined;
  return { type: "grammar", variants: { [format]: tool.grammar.definition } };
}

function toPiTool(
  tool: ToolDeclaration,
  supportedFreeformSyntaxes: ReadonlySet<string>,
): PiTool | undefined {
  if (tool instanceof FreeformToolDeclaration) {
    const constrainedSampling = toPiConstrainedSampling(tool, supportedFreeformSyntaxes);
    if (constrainedSampling !== undefined) {
      return {
        name: tool.name,
        description: tool.freeformDescription ?? tool.description,
        parameters: FREEFORM_TOOL_PARAMETERS,
        constrainedSampling,
      };
    }
    return {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    };
  }
  if (tool instanceof FunctionToolDeclaration) {
    return {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    };
  }
  return undefined;
}

function isActiveFreeformTool(
  tool: ToolDeclaration,
  supportedFreeformSyntaxes: ReadonlySet<string>,
): boolean {
  return (
    tool instanceof FreeformToolDeclaration &&
    tool.grammar !== undefined &&
    supportedFreeformSyntaxes.has(tool.grammar.syntax) &&
    tool.grammar.syntax in FREEFORM_GRAMMAR_FORMATS
  );
}

function collectFreeformToolNames(
  tools: readonly ToolDeclaration[],
  messages: readonly Message[],
  supportedFreeformSyntaxes: ReadonlySet<string> = new Set(),
): Set<string> {
  const names = new Set<string>();
  for (const tool of tools) {
    if (isActiveFreeformTool(tool, supportedFreeformSyntaxes)) names.add(tool.name);
  }
  for (const message of messages) {
    if (message instanceof AddToolMessage) {
      if (isActiveFreeformTool(message.tool, supportedFreeformSyntaxes)) names.add(message.tool.name);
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

function applyAnthropicReasoningEffortPayload(
  payload: unknown,
  effort: string,
): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  return {
    ...(payload as Record<string, unknown>),
    thinking: { type: "adaptive" },
    output_config: { effort },
  };
}

function stripAnthropicEagerInputStreaming(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.tools)) return payload;
  return {
    ...record,
    tools: record.tools.map((tool) => {
      if (typeof tool !== "object" || tool === null || !("eager_input_streaming" in tool)) {
        return tool;
      }
      const { eager_input_streaming: _, ...rest } = tool as Record<string, unknown>;
      return rest;
    }),
  };
}

function stripEmptyAnthropicThinking(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.messages)) return payload;
  return {
    ...record,
    messages: record.messages.map((msg) => {
      if (typeof msg !== "object" || msg === null) return msg;
      const m = msg as Record<string, unknown>;
      if (m.role !== "assistant" || !Array.isArray(m.content)) return msg;
      const filtered = m.content.filter((part) => {
        if (typeof part !== "object" || part === null) return true;
        const p = part as Record<string, unknown>;
        return !(p.type === "thinking" && (!p.thinking || p.thinking === ""));
      });
      return filtered.length === m.content.length ? msg : { ...m, content: filtered };
    }),
  };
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
  freeformToolNames: ReadonlySet<string> = new Set(),
  tools: readonly ToolDeclaration[] = [],
  inHistory = false,
  supportedFreeformSyntaxes: ReadonlySet<string> = new Set(),
): TranscriptContext {
  const timestamp = Date.now();
  const midConvoDeveloper = supportsMidConvoDeveloper(model);
  const { systemPrompt, messages: remainingMessages } = projectSystemPrompt(
    request.messages,
    inHistory,
  );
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

  for (const message of remainingMessages) {
    if (message instanceof AddToolMessage) {
      const piTool = toPiTool(message.tool, supportedFreeformSyntaxes);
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
      const replay = message.meta.get(WireAssistantField);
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
    systemPrompt,
    messages,
    tools: tools.flatMap((tool) => {
      if (deferredToolNames?.has(tool.name)) return [];
      const piTool = toPiTool(tool, supportedFreeformSyntaxes);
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
          arguments: unwrapFreeformArguments(name, args, freeformToolNames),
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
  normalizeInputTokens?: (raw: Usage) => number,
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
          id: brand<ToolCallId>(block.id),
          name: block.name,
          arguments: unwrapFreeformArguments(block.name, block.arguments, freeformToolNames),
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

  const QUOTA_OR_BILLING_PATTERN =
    /insufficient_quota|quota[_\s-]?exceeded|exceeded_current_quota|billing|freeusagelimiterror|gousagelimiterror|subscription_sharing_usage_limit_exceeded/i;

  function classifyProviderError(
    message: string,
    httpMeta: { readonly statusCode?: number; readonly headers?: Headers },
  ) {
    if (CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message))) {
      return ContextOverflowErrorInfo.create({ message });
    }
    // An error after an HTTP 2xx response means the stream failed mid-flight rather than an HTTP rejection.
    const statusCode =
      httpMeta.statusCode !== undefined && httpMeta.statusCode >= 200 && httpMeta.statusCode < 300
        ? undefined
        : httpMeta.statusCode;
    return toLlmError({
      message,
      statusCode,
      headers: httpMeta.headers,
      retryable: QUOTA_OR_BILLING_PATTERN.test(message) ? false : undefined,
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
  const inputTokens = normalizeInputTokens ? normalizeInputTokens(result.usage) : result.usage.input;
  const usage = new LlmUsage()
    .set(InputTokensField, inputTokens)
    .set(OutputTokensField, result.usage.output)
    .set(CacheReadTokensField, result.usage.cacheRead)
    .set(CacheWriteTokensField, result.usage.cacheWrite);
  if (result.usage.reasoning !== undefined) {
    usage.set(ReasoningTokensField, result.usage.reasoning);
  }
  if (
    result.usage.cost.totalFromProvider === true &&
    Number.isFinite(result.usage.cost.total) &&
    result.usage.cost.total >= 0
  ) {
    usage.set(ProviderReportedCostField, {
      amount: result.usage.cost.total,
      currency: "USD",
    });
  }
  return {
    message: AssistantMessage.create({
      provider,
      model: request.model,
      content,
      meta: new MessageMeta().set(WireAssistantField, result),
    }),
    usage,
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
              freeformSyntaxes: override.freeformSyntaxes ?? remote.freeformSyntaxes,
            }
          : remote,
      );
    }
    return [...models.values()];
  });

  private readonly cacheApartModels = new Set<string>();

  constructor(private readonly state: ShallowRef<RuntimeProvider | undefined>) {
    super();
  }

  private normalizeAnthropicRelayInput(
    modelKey: string,
    raw: Usage,
    context: TranscriptContext,
    request: ModelRequest,
  ): number {
    const cached = (raw.cacheRead ?? 0) + (raw.cacheWrite ?? 0);
    if (cached > 0 && raw.input < cached) {
      this.cacheApartModels.add(modelKey);
      return raw.input;
    }
    if (this.cacheApartModels.has(modelKey)) return raw.input;
    if (cached <= 0 || raw.input < cached || cached * CACHE_MOST_DEN < raw.input * CACHE_MOST_NUM) {
      return raw.input;
    }
    const estimate = estimateContextTokens(context, request);
    if (estimate <= 0 || estimate * ESTIMATE_SLACK_DEN > raw.input * ESTIMATE_SLACK_NUM) {
      return raw.input;
    }
    return raw.input - cached;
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
      if (model.freeformSyntaxes !== undefined)
        info.set(ModelFreeformSyntaxesField, model.freeformSyntaxes);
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
    const {
      messages: toolMessages,
      tools,
      deferredToolNames,
    } = projectToolUpdates(request.messages, entry.toolUpdate);
    const asyncTools =
      entry.asyncTools ?? (api === "openai-responses" || api === "azure-openai-responses");
    const projected = projectPendingToolResults({ ...request, messages: toolMessages }, asyncTools);
    const requested = projected.options?.get(ReasoningField) ?? defaultReasoning(entry);
    const reasoning = efforts.find((effort) => effort === requested);
    const key = current.apiKey;
    const supportedFreeformSyntaxes = resolveSupportedFreeformSyntaxes(api, entry);
    const freeformToolNames = collectFreeformToolNames(
      tools,
      projected.messages,
      supportedFreeformSyntaxes,
    );
    const context = toContext(
      projected,
      model,
      deferredToolNames,
      freeformToolNames,
      tools,
      entry.systemPromptUpdate === "in-history",
      supportedFreeformSyntaxes,
    );
    return this.streamAttempt(
      projected,
      model,
      context,
      reasoning,
      model.api === "anthropic-messages" && entry.efforts?.length ? reasoning : undefined,
      key,
      freeformToolNames,
      asyncTools,
    );
  }

  private streamAttempt(
    request: ModelRequest,
    model: Model<ProviderProtocol>,
    context: TranscriptContext,
    reasoning: SimpleStreamOptions["reasoning"],
    anthropicEffort: string | undefined,
    key: string | undefined,
    freeformToolNames: ReadonlySet<string>,
    asyncTools: boolean,
  ): LlmStream {
    // Vertex and Bedrock fall back to ADC / AWS SigV4 when apiKey is omitted, whereas HTTP+key adapters require a placeholder.
    const usesNativeCredentialChain =
      model.api === "google-vertex" || model.api === "bedrock-converse-stream";
    const apiKey = key || (usesNativeCredentialChain ? undefined : "harness-keyless");
    let imagePayloadError: ImagePayloadErrorInfo | undefined;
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
      signal: request.signal,
      transport: "sse",
      maxRetries: 0,
      timeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      onPayload(payload) {
        if (model.api !== "anthropic-messages") return payload;
        let next = stripEmptyAnthropicThinking(payload);
        if (!model.id.includes("claude")) {
          next = stripAnthropicEagerInputStreaming(next);
        }
        if (anthropicEffort !== undefined) {
          next = applyAnthropicReasoningEffortPayload(next, anthropicEffort);
        }
        if (asyncTools) {
          next = applyAnthropicAsyncToolsPayload(next, runningOccurrences);
        }
        return next;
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
        const send = (body?: string) => {
          if (body !== undefined) reqHeaders.delete("content-length");
          return fetch(input, {
            ...init,
            ...(body !== undefined ? { body } : {}),
            headers: reqHeaders,
            redirect: "error",
          });
        };
        let response: Response;
        try {
          response = typeof init?.body === "string"
            ? await requestWithImageBudget(init.body, send, init.signal ?? request.signal)
            : await send();
        } catch (error) {
          if (error instanceof LlmError && error.info instanceof ImagePayloadErrorInfo) {
            imagePayloadError = error.info;
          }
          throw error;
        }
        statusCode = response.status;
        headers = response.headers;
        return withStreamIdleTimeout(
          response,
          DEFAULT_STREAM_IDLE_TIMEOUT_MS,
          init?.signal ?? request.signal,
        );
      },
    });
    const deductRelayCache =
      model.api === "anthropic-messages" &&
      this.state.value?.summary.deductRelayCacheFromInput !== false;
    const modelKey = `${model.provider}\0${model.id}`;
    const normalizeInputTokens = deductRelayCache
      ? (raw: Usage) => this.normalizeAnthropicRelayInput(modelKey, raw, context, request)
      : undefined;
    let result: Promise<LlmResponse> | undefined;
    const collect = () =>
      (result ??= stream
        .result()
        .then((response) => {
          const result = toResponse(
            model.provider,
            request,
            response,
            { statusCode, headers },
            freeformToolNames,
            normalizeInputTokens,
          );
          return imagePayloadError ? { ...result, error: imagePayloadError } : result;
        }));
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
