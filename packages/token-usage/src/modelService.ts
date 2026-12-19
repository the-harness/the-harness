import { brand } from "@harness/brand";
import {
  AbortedErrorInfo,
  LlmError,
  LlmUsage,
  StreamAttemptUsageChunk,
  StreamFinishChunk,
  type LlmChunk,
  type LlmResponse,
  type LlmStream,
} from "@harness/llm";
import {
  ModelService,
  type LlmModelInfo,
  type ModelId,
  type ModelProviderId,
  type ModelServiceRequest,
} from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import type { TokenUsageStore } from "./store.ts";
import type { TokenUsageRecordStatus } from "./types.ts";

function resolveResponseStatus(response: LlmResponse): TokenUsageRecordStatus {
  if (response.error === undefined) return "completed";
  if (response.error instanceof AbortedErrorInfo) return "canceled";
  return "failed";
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof LlmError && error.info instanceof AbortedErrorInfo) return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

function extractErrorUsage(error: unknown): LlmUsage | undefined {
  if (typeof error !== "object" || error === null || !("usage" in error)) return undefined;
  const usage = (error as { readonly usage?: unknown }).usage;
  return usage instanceof LlmUsage ? usage : undefined;
}

export interface TokenUsageModelServiceOptions {
  readonly providerId?: ModelProviderId;
  readonly modelId?: ModelId;
}

export class TokenUsageModelService extends ModelService {
  readonly #inner: ModelService;
  readonly #store: TokenUsageStore;
  readonly #providerId: ModelProviderId | undefined;
  readonly #modelId: ModelId | undefined;

  constructor(
    inner: ModelService,
    store: TokenUsageStore,
    options: TokenUsageModelServiceOptions = {},
  ) {
    super();
    this.#inner = inner;
    this.#store = store;
    this.#providerId = options.providerId;
    this.#modelId = options.modelId;
  }

  override get model(): LlmModelInfo | undefined {
    return this.#inner.model;
  }

  override stream(request: ModelServiceRequest): LlmStream {
    const info = this.#inner.model;
    const innerStream = this.#inner.stream(request);
    const providerId = this.#providerId ?? info?.provider;
    const modelId = this.#modelId ?? info?.id;
    if (providerId === undefined || modelId === undefined) {
      return innerStream;
    }

    const store = this.#store;
    const sessionId = request.sessionId ? brand<SessionId>(request.sessionId) : undefined;
    const usageSource = request.usageSource;

    let settled = false;
    const recordedAttempts = new Set<number>();

    const recordFinal = (
      response: LlmResponse | undefined,
      fallbackStatus: "failed" | "canceled",
      partialUsage?: LlmUsage,
    ) => {
      if (settled) return;
      settled = true;
      const usage = response?.usage ?? partialUsage;
      if (!usage) return;

      const status = response ? resolveResponseStatus(response) : fallbackStatus;
      store.record({
        sessionId,
        messageId: response?.message.id,
        source: usageSource,
        providerId,
        modelId,
        servedModelId: response?.message.model || undefined,
        status,
        usage,
      });
    };

    const recordAttempt = (chunk: StreamAttemptUsageChunk) => {
      if (recordedAttempts.has(chunk.attempt)) return;
      recordedAttempts.add(chunk.attempt);
      store.record({
        sessionId,
        source: usageSource,
        providerId,
        modelId,
        status: "retried",
        usage: chunk.usage,
      });
    };

    return {
      async *[Symbol.asyncIterator](): AsyncIterator<LlmChunk> {
        try {
          for await (const chunk of innerStream) {
            if (chunk instanceof StreamAttemptUsageChunk) {
              recordAttempt(chunk);
            } else if (chunk instanceof StreamFinishChunk) {
              recordFinal(chunk.response, "failed");
            }
            yield chunk;
          }
        } catch (error) {
          recordFinal(
            undefined,
            isAbortError(error, request.signal) ? "canceled" : "failed",
            extractErrorUsage(error),
          );
          throw error;
        }
      },

      result(): Promise<LlmResponse> {
        return innerStream.result().then(
          (response) => {
            recordFinal(response, "failed");
            return response;
          },
          (error: unknown) => {
            recordFinal(
              undefined,
              isAbortError(error, request.signal) ? "canceled" : "failed",
              extractErrorUsage(error),
            );
            throw error;
          },
        );
      },
    };
  }
}
