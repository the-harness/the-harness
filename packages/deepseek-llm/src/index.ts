import { AuthService } from "@harness/auth";
import { brand } from "@harness/brand";
import { createDescriptor, CurrentScope, inject, optionalInject, useServices } from "@harness/di";
import { FileService } from "@harness/files";
import {
  AbortedErrorInfo,
  AssistantMessage,
  CacheReadTokensField,
  CacheWriteTokensField,
  ContextOverflowErrorInfo,
  DeveloperMessage,
  DocumentBlock,
  extractText,
  ImageBlock,
  InputTokensField,
  LlmError,
  LlmErrorInfo,
  LlmUsage,
  MaxTokensErrorInfo,
  MediaBlock,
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
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  projectPendingToolResults,
  type ContentBlock,
  type LlmChunk,
  type LlmResponse,
  type LlmStream,
  type Message,
  type ToolCallId,
  type ToolDeclaration,
} from "@harness/llm";
import { z } from "zod";

export const CacheWrite1hTokensField = LlmUsage.defineField(
  "core:deepseek-llm:cache-write-1h-tokens",
  z.number(),
);
import {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  requestWithImageBudget,
  toLlmError,
  withStreamIdleTimeout,
} from "@harness/llm-retry";
import {
  ImageModality,
  LlmModelInfo,
  MaxTokensField,
  ModelIdField,
  ModelMaxTokensField,
  ModelService,
  PdfModality,
  TemperatureField,
  type ModelId,
} from "@harness/model";
import {
  DelegatingModelService,
  ModelProvider,
  type ModelRequest,
} from "@harness/model-provider";
import { projectSystemPrompt } from "@harness/llm-system-prompt";
import { ReasoningCapabilityField, ReasoningField } from "@harness/model-selection";
import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from "reactivity";
import {
  createScopedRequestSignal,
  DEEPSEEK_DEFAULT_MODELS,
  deepseekMessagesRoot,
  toDeepSeekModelInfo,
  type DeepSeekModelConfig,
} from "@harness/deepseek-core";
import { AddToolMessage, projectToolUpdates, RemoveToolMessage } from "@harness/llm-tool-update";
import { DEEPSEEK_FILES_BETA, DeepSeekFileService } from "@harness/deepseek-files";

export interface DeepSeekLlmProviderOptions {
  readonly baseUrl?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly models?: MaybeRefOrGetter<readonly DeepSeekModelConfig[]>;
  readonly preferFilesApi?: boolean;
  readonly defaultReasoningEffort?: string;
  readonly fetch?: typeof fetch;
}

interface WireInputBlock {
  readonly type: "text" | "image" | "document";
  readonly text?: string;
  readonly source?:
    | { readonly type: "base64"; readonly media_type: string; readonly data: string }
    | { readonly type: "url"; readonly url: string }
    | { readonly type: "file"; readonly file_id: string };
}

const DEEPSEEK_TOOL_CHANGES_BETA = "mid-conversation-tool-changes-2026-07-01";
const QUOTA_OR_BILLING_PATTERN =
  /insufficient_quota|quota[_\s-]?exceeded|exceeded_current_quota|billing|freeusagelimiterror|gousagelimiterror|subscription_sharing_usage_limit_exceeded/i;

function isQuotaOrBillingMessage(message: string): boolean {
  return QUOTA_OR_BILLING_PATTERN.test(message);
}

type WireBlock =
  | WireInputBlock
  | { readonly type: "thinking"; readonly thinking: string; readonly signature?: string }
  | {
      readonly type: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly input: Record<string, unknown>;
    }
  | {
      readonly type: "tool_result";
      readonly tool_use_id: string;
      readonly content: readonly WireInputBlock[];
      readonly is_error?: boolean;
    }
  | {
      readonly type: "tool_addition";
      readonly tool: { readonly type: "tool_reference"; readonly name: string };
    }
  | {
      readonly type: "tool_removal";
      readonly tool: { readonly type: "tool_reference"; readonly name: string };
    };

interface WireMessage {
  readonly role: "user" | "assistant" | "system";
  readonly content: WireBlock[];
}

function parseJsonObject(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function extractStaleFileId(errorText: string): string | undefined {
  const match = /file[-_][a-zA-Z0-9_-]+/.exec(errorText);
  return match?.[0];
}

const FREEFORM_INPUT_SCHEMA = {
  type: "object",
  properties: { input: { type: "string" } },
  required: ["input"],
  additionalProperties: false,
} as const;

function collectFreeformToolNames(
  tools: readonly ToolDeclaration[],
  messages: readonly Message[],
): Set<string> {
  const names = new Set<string>();
  for (const tool of tools) {
    if (tool instanceof FreeformToolDeclaration) names.add(tool.name);
  }
  for (const message of messages) {
    if (message instanceof AddToolMessage) {
      if (message.tool instanceof FreeformToolDeclaration) names.add(message.tool.name);
      else names.delete(message.tool.name);
    }
  }
  return names;
}

function serializeTools(
  tools: readonly ToolDeclaration[] | undefined,
  deferredToolNames: ReadonlySet<string>,
): unknown[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  const serialized = tools.flatMap((tool) => {
    const schema =
      tool instanceof FunctionToolDeclaration
        ? tool.parameters
        : tool instanceof FreeformToolDeclaration
          ? FREEFORM_INPUT_SCHEMA
          : undefined;
    if (schema === undefined) return [];
    return [
      {
        name: tool.name,
        description: tool.description,
        input_schema: schema,
        ...(deferredToolNames.has(tool.name) ? { defer_loading: true } : {}),
      },
    ];
  });
  return serialized.length > 0 ? serialized : undefined;
}

async function parseSseEvents(
  body: ReadableStream<Uint8Array>,
): Promise<AsyncIterable<Record<string, unknown>>> {
  const decoder = new TextDecoderStream() as TransformStream<Uint8Array, string>;
  const reader = body.pipeThrough(decoder).getReader();
  return {
    async *[Symbol.asyncIterator]() {
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          let boundaryIndex: number;
          while ((boundaryIndex = buffer.indexOf("\n\n")) !== -1) {
            const rawFrame = buffer.slice(0, boundaryIndex);
            buffer = buffer.slice(boundaryIndex + 2);
            const dataLines: string[] = [];
            for (const line of rawFrame.split(/\r?\n/)) {
              if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (dataLines.length === 0) continue;
            const dataStr = dataLines.join("\n");
            if (dataStr === "[DONE]") continue;
            const parsed = JSON.parse(dataStr) as Record<string, unknown>;
            yield parsed;
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
  };
}

export class DeepSeekLlmProvider extends ModelProvider {
  readonly options: DeepSeekLlmProviderOptions;

  private readonly requestSignal = createScopedRequestSignal();
  protected readonly currentScope = inject(CurrentScope);
  protected readonly auth = optionalInject(AuthService);
  protected readonly fileService = optionalInject(FileService);
  protected readonly modelConfigs: ComputedRef<readonly DeepSeekModelConfig[]> = computed(() =>
    this.options.models === undefined ? DEEPSEEK_DEFAULT_MODELS : toValue(this.options.models),
  );
  protected readonly resolvedModels: ComputedRef<readonly LlmModelInfo[]> = computed(() => {
    const providerId = this.currentScope.id;
    return this.modelConfigs.value.flatMap((config) => {
      const model = toDeepSeekModelInfo(providerId, config);
      if (model === undefined) return [];
      const reasoning = this.defaultReasoning(config);
      const capability = model.get(ReasoningCapabilityField);
      const supported = capability?.supported ?? false;
      return [
        new LlmModelInfo(model)
          .set(ModelIdField, brand<ModelId>(`${providerId}/${model.id}`))
          .set(ReasoningCapabilityField, {
            supported,
            default:
              reasoning !== undefined && typeof supported === "boolean"
                ? reasoning !== false && reasoning !== "off"
                : reasoning,
          }),
      ];
    });
  });

  constructor(options: DeepSeekLlmProviderOptions = {}) {
    super();
    this.options = options;
  }

  override get models(): readonly LlmModelInfo[] {
    return this.resolvedModels.value;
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
    request = { ...request, signal: this.requestSignal(request.signal) };
    const providerId = this.currentScope.id;
    const config = this.modelConfigs.value.find(
      (model) => model.id === request.model || `${providerId}/${model.id}` === request.model,
    );
    return this.streamAttempt(request, config);
  }

  protected streamAttempt(
    request: ModelRequest,
    config: DeepSeekModelConfig | undefined,
  ): LlmStream {
    let settleResult!: (res: LlmResponse) => void;
    let rejectResult!: (err: unknown) => void;
    const resultPromise = new Promise<LlmResponse>((resolve, reject) => {
      settleResult = resolve;
      rejectResult = reject;
    });
    resultPromise.catch(() => {});

    const generator = this.runMessagesStream(request, config, settleResult, rejectResult);

    return {
      result: () => resultPromise,
      [Symbol.asyncIterator]() {
        return generator;
      },
    };
  }

  protected async *runMessagesStream(
    request: ModelRequest,
    config: DeepSeekModelConfig | undefined,
    settleResult: (res: LlmResponse) => void,
    rejectResult: (err: unknown) => void,
  ): AsyncGenerator<LlmChunk> {
    let settled = false;
    try {
      yield StreamStartChunk.create();
      request.signal?.throwIfAborted();
      if (config === undefined) {
        throw new LlmError(`unknown DeepSeek model '${request.model}'`);
      }

      const model = toDeepSeekModelInfo(this.currentScope.id, config);
      if (model === undefined) {
        throw new LlmError(`Incomplete metadata for DeepSeek model '${config.id}'`);
      }

      const maxTokens = request.options?.get(MaxTokensField) ?? model.get(ModelMaxTokensField) ?? 0;
      if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
        throw new LlmError(
          `Model '${config.id}' requires a positive maxTokens in its configuration or request`,
        );
      }

      const preferFiles = this.options.preferFilesApi !== false && this.fileService !== undefined;
      let useInlineFallback = !preferFiles;
      const {
        messages: toolMessages,
        tools: declaredTools,
        deferredToolNames,
      } = projectToolUpdates(request.messages, config.toolUpdate);
      const projected = projectPendingToolResults({ ...request, messages: toolMessages }, false);
      const freeformToolNames = collectFreeformToolNames(declaredTools, projected.messages);
      const { systemPrompt: leadingSystem, messages: wireInputMessages } = projectSystemPrompt(
        projected.messages,
        config.systemPromptUpdate === "in-history",
      );

      for (let attempt = 0; attempt < 2; attempt++) {
        const { messages, historySystem, usedFileIds, hasToolChanges } =
          await this.buildWireMessages(
            wireInputMessages,
            config,
            !useInlineFallback,
            projected.signal,
            freeformToolNames,
          );

        const system = [leadingSystem, historySystem].filter(Boolean).join("\n\n");
        const reasoning = projected.options?.get(ReasoningField) ?? this.defaultReasoning(config);
        const thinking = reasoning !== false && reasoning !== "off";
        const tools = serializeTools(declaredTools, deferredToolNames);

        const body: Record<string, unknown> = {
          model: config.id,
          stream: true,
          max_tokens: maxTokens,
          messages,
          thinking:
            reasoning !== undefined ? { type: thinking ? "enabled" : "disabled" } : undefined,
          output_config:
            thinking && typeof reasoning === "string" && config.supportsReasoningEffort !== false
              ? { effort: reasoning }
              : undefined,
          system: system.length > 0 ? system : undefined,
          temperature: request.options?.get(TemperatureField),
          tools,
        };

        const root = deepseekMessagesRoot(this.options.baseUrl);
        const betas: string[] = [];
        if (usedFileIds) betas.push(DEEPSEEK_FILES_BETA);
        if (hasToolChanges) betas.push(DEEPSEEK_TOOL_CHANGES_BETA);
        const headers: Record<string, string> = {
          "content-type": "application/json",
          accept: "text/event-stream",
          "anthropic-version": "2023-06-01",
          ...(betas.length > 0 ? { "anthropic-beta": betas.join(",") } : {}),
        };

        const response = await requestWithImageBudget(
          JSON.stringify(body),
          (serialized) => this.authorizedFetch(`${root}/messages`, {
            method: "POST",
            redirect: "error",
            headers,
            body: serialized,
            signal: request.signal,
          }),
          request.signal,
        );

        if (!response.ok) {
          const errorText = await response.text();
          if (attempt === 0 && usedFileIds && this.fileService instanceof DeepSeekFileService) {
            const staleId = extractStaleFileId(errorText);
            if (staleId !== undefined) {
              this.fileService.invalidate(staleId);
              continue;
            }
          }
          const message = `DeepSeek Messages HTTP ${response.status}: ${errorText}`;
          throw toLlmError({
            message,
            statusCode: response.status,
            headers: response.headers,
            retryable: isQuotaOrBillingMessage(message) ? false : undefined,
          });
        }

        const guarded = withStreamIdleTimeout(
          response,
          DEFAULT_STREAM_IDLE_TIMEOUT_MS,
          request.signal,
        );
        if (guarded.body === null) {
          throw new Error("DeepSeek Messages returned an empty response body");
        }

        const events = await parseSseEvents(guarded.body);
        const usage = new LlmUsage();
        const contentBlocks: ContentBlock[] = [];
        const activeBlocks = new Map<
          number,
          | { type: "text"; index: number; text: string }
          | { type: "thinking"; index: number; thinking: string; signature?: string }
          | { type: "tool_use"; index: number; id: ToolCallId; name: string; json: string }
        >();
        let stopReason: LlmErrorInfo | undefined;
        let nextIndex = 0;

        for await (const event of events) {
          const eventType = event["type"];
          if (eventType === "error" || (eventType === undefined && "error" in event)) {
            const failure = event["error"] as { readonly message?: unknown } | undefined;
            const message = failure?.message;
            const resolvedMessage =
              typeof message === "string" ? message : "DeepSeek Messages stream failed";
            throw toLlmError({
              message: resolvedMessage,
              retryable: isQuotaOrBillingMessage(resolvedMessage) ? false : undefined,
            });
          } else if (eventType === "message_start") {
            const msg = event["message"] as Record<string, unknown> | undefined;
            const rawUsage = msg?.["usage"] as Record<string, unknown> | undefined;
            if (rawUsage) {
              this.applyUsage(usage, rawUsage);
            }
          } else if (eventType === "content_block_start") {
            const idx = Number(event["index"] ?? activeBlocks.size);
            const block = event["content_block"] as Record<string, unknown> | undefined;
            if (!block) continue;
            const blockType = block["type"];
            if (blockType !== "text" && blockType !== "thinking" && blockType !== "tool_use") continue;
            const index = nextIndex++;
            if (blockType === "text") {
              const initialText = typeof block["text"] === "string" ? block["text"] : "";
              activeBlocks.set(idx, { type: "text", index, text: initialText });
              yield TextStartChunk.create({ index });
              if (initialText) {
                yield TextDeltaChunk.create({ index, delta: initialText });
              }
            } else if (blockType === "thinking") {
              const initialThinking =
                typeof block["thinking"] === "string" ? block["thinking"] : "";
              const sig = typeof block["signature"] === "string" ? block["signature"] : undefined;
              activeBlocks.set(idx, {
                type: "thinking",
                index,
                thinking: initialThinking,
                signature: sig,
              });
              yield ThinkingStartChunk.create({ index });
              if (initialThinking) {
                yield ThinkingDeltaChunk.create({ index, delta: initialThinking });
              }
            } else if (blockType === "tool_use") {
              const id = brand<ToolCallId>(String(block["id"] ?? ""));
              const name = String(block["name"] ?? "");
              activeBlocks.set(idx, { type: "tool_use", index, id, name, json: "" });
              yield ToolCallStartChunk.create({ index, id, name });
            }
          } else if (eventType === "content_block_delta") {
            const idx = Number(event["index"] ?? 0);
            const active = activeBlocks.get(idx);
            const delta = event["delta"] as Record<string, unknown> | undefined;
            if (!active || !delta) continue;
            const deltaType = delta["type"];
            if (deltaType === "text_delta" && active.type === "text") {
              const chunk = String(delta["text"] ?? "");
              active.text += chunk;
              yield TextDeltaChunk.create({ index: active.index, delta: chunk });
            } else if (deltaType === "thinking_delta" && active.type === "thinking") {
              const chunk = String(delta["thinking"] ?? "");
              active.thinking += chunk;
              yield ThinkingDeltaChunk.create({ index: active.index, delta: chunk });
            } else if (deltaType === "signature_delta" && active.type === "thinking") {
              active.signature = (active.signature ?? "") + String(delta["signature"] ?? "");
            } else if (deltaType === "input_json_delta" && active.type === "tool_use") {
              const chunk = String(delta["partial_json"] ?? "");
              active.json += chunk;
              yield ToolCallDeltaChunk.create({ index: active.index, delta: chunk });
            }
          } else if (eventType === "content_block_stop") {
            const idx = Number(event["index"] ?? 0);
            const active = activeBlocks.get(idx);
            if (!active) continue;
            const { index } = active;
            if (active.type === "text") {
              const block = TextBlock.create({ text: active.text });
              contentBlocks[index] = block;
              yield TextEndChunk.create({ index, block });
            } else if (active.type === "thinking") {
              const block = ThinkingBlock.create({
                thinking: active.thinking,
                signature: active.signature,
              });
              contentBlocks[index] = block;
              yield ThinkingEndChunk.create({ index, block });
            } else if (active.type === "tool_use") {
              const args = active.json || "{}";
              let parsedObj: Record<string, unknown>;
              try {
                const parsed = JSON.parse(args) as unknown;
                if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                  throw new Error("Tool arguments must be a JSON object");
                }
                parsedObj = parsed as Record<string, unknown>;
              } catch (err) {
                throw new LlmError(`Invalid JSON arguments for tool '${active.name}'`, {
                  retry: {},
                  cause: err,
                });
              }
              const rawInput = parsedObj["input"];
              const block = ToolCallBlock.create({
                id: active.id,
                name: active.name,
                arguments:
                  freeformToolNames.has(active.name) && typeof rawInput === "string"
                    ? rawInput
                    : args,
              });
              contentBlocks[index] = block;
              yield ToolCallEndChunk.create({ index, block });
            }
          } else if (eventType === "message_delta") {
            const delta = event["delta"] as Record<string, unknown> | undefined;
            const rawStop = delta?.["stop_reason"];
            if (rawStop === "max_tokens") stopReason = MaxTokensErrorInfo.create({});
            else if (rawStop === "refusal") stopReason = UnknownErrorInfo.create({});
            else if (
              rawStop === "tool_use" ||
              rawStop === "end_turn" ||
              rawStop === "stop_sequence"
            )
              stopReason = undefined;
            const rawUsage = event["usage"] as Record<string, unknown> | undefined;
            if (rawUsage) {
              this.applyUsage(usage, rawUsage);
            }
          }
        }

        const finalUsage = usage;

        request.signal?.throwIfAborted();
        const content = contentBlocks.filter((block) => block !== undefined);
        const isEmpty = stopReason === undefined && content.length === 0;
        const resolvedError = isEmpty
          ? UnknownErrorInfo.create({
              message: "DeepSeek Messages returned an empty response",
              retry: {},
            })
          : stopReason instanceof UnknownErrorInfo
            ? UnknownErrorInfo.create({
                message: "DeepSeek refused to answer under content safety review",
              })
            : stopReason;
        const finalResponse: LlmResponse = {
          message: AssistantMessage.create({
            content,
            provider: this.currentScope.id,
            model: request.model,
          }),
          error: resolvedError,
          usage: finalUsage,
        };

        settled = true;
        settleResult(finalResponse);
        yield StreamFinishChunk.create({ response: finalResponse });
        return;
      }
    } catch (error) {
      const isAborted = Boolean(request.signal?.aborted);
      const message = error instanceof Error ? error.message : String(error);
      const classified =
        error instanceof LlmError
          ? error
          : /context[_\s-]?length|maximum context|prompt is too long|too many tokens|token limit/i.test(
                message,
              )
            ? new LlmError(ContextOverflowErrorInfo.create({ message }), { cause: error })
            : toLlmError({
                message,
                cause: error,
                retryable: isQuotaOrBillingMessage(message) ? false : undefined,
              });
      const errResponse: LlmResponse = {
        message: AssistantMessage.create({
          content: [],
          provider: this.currentScope.id,
          model: request.model,
        }),
        error: isAborted ? AbortedErrorInfo.create({}) : LlmErrorInfo.from(classified),
      };
      settled = true;
      settleResult(errResponse);
      rejectResult(error);
      yield StreamFinishChunk.create({ response: errResponse });
    } finally {
      if (!settled) {
        settleResult({
          message: AssistantMessage.create({
            content: [],
            provider: this.currentScope.id,
            model: request.model,
          }),
          error: AbortedErrorInfo.create({}),
        });
      }
    }
  }

  protected applyUsage(target: LlmUsage, raw: Record<string, unknown>): void {
    if (typeof raw["input_tokens"] === "number") {
      target.set(InputTokensField, raw["input_tokens"]);
    }
    if (typeof raw["output_tokens"] === "number") {
      target.set(OutputTokensField, raw["output_tokens"]);
    }
    if (typeof raw["cache_read_input_tokens"] === "number") {
      target.set(CacheReadTokensField, raw["cache_read_input_tokens"]);
    }
    if (typeof raw["cache_creation_input_tokens"] === "number") {
      target.set(CacheWriteTokensField, raw["cache_creation_input_tokens"]);
    }
    const cacheCreation = raw["cache_creation"] as Record<string, unknown> | undefined;
    if (typeof cacheCreation?.["ephemeral_1h_input_tokens"] === "number") {
      target.set(CacheWrite1hTokensField, cacheCreation["ephemeral_1h_input_tokens"]);
    }
    if (typeof raw["reasoning_tokens"] === "number") {
      target.set(ReasoningTokensField, raw["reasoning_tokens"]);
    }
  }

  protected defaultReasoning(config: DeepSeekModelConfig): boolean | string | undefined {
    return config.reasoning === false
      ? config.defaultReasoning
      : (this.options.defaultReasoningEffort ?? config.defaultReasoning);
  }

  protected async buildWireMessages(
    history: readonly Message[],
    config: DeepSeekModelConfig,
    useFilesApi: boolean,
    signal?: AbortSignal,
    freeformToolNames: ReadonlySet<string> = new Set(),
  ): Promise<{
    readonly messages: WireMessage[];
    readonly historySystem: string | undefined;
    readonly usedFileIds: boolean;
    readonly hasToolChanges: boolean;
  }> {
    const inHistory = config.systemPromptUpdate === "in-history";
    const modalities = config.inputModalities ?? [];
    const acceptsImage = modalities.some((m) => m instanceof ImageModality);
    const acceptsPdf = modalities.some((m) => m instanceof PdfModality);
    let usedFileIds = false;
    let hasToolChanges = false;

    const toInputBlocks = async (blocks: readonly ContentBlock[]): Promise<WireInputBlock[]> => {
      const out: WireInputBlock[] = [];
      for (const block of blocks) {
        if (block instanceof TextBlock) {
          if (block.text.length > 0) {
            out.push({ type: "text", text: block.text });
          }
        } else if (
          (block instanceof ImageBlock && acceptsImage) ||
          (block instanceof DocumentBlock && acceptsPdf)
        ) {
          const wireKind = block instanceof ImageBlock ? "image" : "document";
          if (block.fileId !== undefined) {
            usedFileIds = true;
            out.push({
              type: wireKind,
              source: { type: "file", file_id: block.fileId },
            });
          } else if (block.data !== undefined && useFilesApi && this.fileService !== undefined) {
            try {
              const purpose =
                block instanceof DocumentBlock
                  ? (block.purpose ?? "rich_layout_recognition")
                  : "user_data";
              const uploaded = await this.fileService.upload({
                data: base64ToUint8Array(block.data),
                filename: block.filename ?? (wireKind === "image" ? "image.png" : "document.pdf"),
                mimeType: block.mimeType,
                purpose,
                signal,
              });
              usedFileIds = true;
              out.push({
                type: wireKind,
                source: { type: "file", file_id: uploaded.fileId },
              });
            } catch {
              out.push({
                type: wireKind,
                source: { type: "base64", media_type: block.mimeType, data: block.data },
              });
            }
          } else if (block.data !== undefined) {
            out.push({
              type: wireKind,
              source: { type: "base64", media_type: block.mimeType, data: block.data },
            });
          } else if (block.url !== undefined) {
            out.push({
              type: wireKind,
              source: { type: "url", url: block.url },
            });
          }
        } else if (block instanceof MediaBlock) {
          const ref = block.fileId ?? block.url ?? block.filename ?? block.mimeType;
          out.push({ type: "text", text: `[media: ${ref}]` });
        }
      }
      return out;
    };

    const messages: WireMessage[] = [];
    let historySystem: string | undefined;
    const systemUpdates: WireMessage[] = [];

    const flushSystemUpdates = () => {
      if (systemUpdates.length === 0) return;
      if (messages.at(-1)?.role === "user") {
        messages.push(...systemUpdates.splice(0));
      }
    };

    for (const msg of history) {
      if (msg instanceof DeveloperMessage) {
        if (inHistory) {
          const text = extractText(msg.content).trim();
          if (text.length > 0) {
            systemUpdates.push({ role: "system", content: [{ type: "text", text }] });
          }
        } else {
          const inputContent = await toInputBlocks(msg.content);
          if (inputContent.length > 0) {
            const escapeClose = (text: string) =>
              text.replace(/<\/system-reminder\s*>/gi, (tag) => `<\\${tag.slice(1)}`);
            const wrapped: WireInputBlock[] = [
              { type: "text", text: "<system-reminder>" },
              ...inputContent.map((block) =>
                block.type === "text"
                  ? { type: "text" as const, text: escapeClose(block.text) }
                  : block,
              ),
              { type: "text", text: "</system-reminder>" },
            ];
            const prev = messages.at(-1);
            if (prev?.role === "user") {
              prev.content.push(...wrapped);
            } else {
              messages.push({ role: "user", content: wrapped });
            }
          }
        }
        continue;
      }
      if (msg instanceof AddToolMessage) {
        hasToolChanges = true;
        systemUpdates.push({
          role: "system",
          content: [
            { type: "tool_addition", tool: { type: "tool_reference", name: msg.tool.name } },
          ],
        });
        continue;
      }
      if (msg instanceof RemoveToolMessage) {
        hasToolChanges = true;
        systemUpdates.push({
          role: "system",
          content: [{ type: "tool_removal", tool: { type: "tool_reference", name: msg.toolName } }],
        });
        continue;
      }
      if (msg instanceof SystemMessage) {
        const text = extractText(msg.content);
        if (inHistory) {
          systemUpdates.push({ role: "system", content: text ? [{ type: "text", text }] : [] });
        } else if (text) {
          historySystem = [historySystem, text].filter(Boolean).join("\n\n");
        }
        continue;
      }
      if (msg instanceof AssistantMessage) {
        const blocks: WireBlock[] = [];
        const sameProviderAndModel =
          msg.provider === this.currentScope.id &&
          (msg.model === config.id || msg.model === `${this.currentScope.id}/${config.id}`);
        for (const block of msg.content) {
          if (block instanceof TextBlock && block.text.length > 0) {
            blocks.push({ type: "text", text: block.text });
          } else if (block instanceof ThinkingBlock) {
            blocks.push({
              type: "thinking",
              thinking: block.thinking,
              signature: sameProviderAndModel ? block.signature : undefined,
            });
          } else if (block instanceof ToolCallBlock) {
            blocks.push({
              type: "tool_use",
              id: block.id,
              name: block.name,
              input: freeformToolNames.has(block.name)
                ? { input: block.arguments }
                : parseJsonObject(block.arguments),
            });
          }
        }
        if (blocks.length === 0) continue;
        flushSystemUpdates();
        const prev = messages.at(-1);
        if (prev?.role === "assistant") {
          prev.content.push(...blocks);
        } else {
          messages.push({ role: "assistant", content: blocks });
        }
      } else if (msg instanceof ToolResultMessage) {
        const inputContent = await toInputBlocks(msg.content);
        const block: WireBlock = {
          type: "tool_result",
          tool_use_id: msg.toolCallId,
          content: inputContent,
          is_error: msg.isError,
        };
        const prev = messages.at(-1);
        if (prev?.role === "user") {
          prev.content.push(block);
        } else {
          messages.push({ role: "user", content: [block] });
        }
      } else if (msg instanceof UserMessage) {
        const inputContent = await toInputBlocks(msg.content);
        if (inputContent.length === 0) continue;
        const prev = messages.at(-1);
        if (prev?.role === "user") {
          prev.content.push(...inputContent);
        } else {
          messages.push({ role: "user", content: [...inputContent] });
        }
      }
    }

    flushSystemUpdates();
    return { messages, historySystem, usedFileIds, hasToolChanges };
  }

  protected async authorizedFetch(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    const baseFetch = this.options.fetch ?? globalThis.fetch;
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const authResult =
      this.auth !== undefined
        ? await this.auth.authorize({
            url,
            method: init?.method ?? "GET",
            signal: init?.signal ?? undefined,
          })
        : undefined;
    init?.signal?.throwIfAborted();
    const headers = new Headers(this.options.headers);
    if (authResult !== undefined) {
      for (const [k, v] of Object.entries(authResult.headers)) {
        headers.set(k, v);
      }
    }
    if (init?.headers !== undefined) {
      const initHeaders = new Headers(init.headers);
      initHeaders.forEach((v, k) => {
        headers.set(k, v);
      });
    }
    return baseFetch(input, { ...init, headers });
  }
}
