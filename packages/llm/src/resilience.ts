import pRetry, { AbortError } from "p-retry";
import { AssistantMessage } from "./message.ts";
import {
  LlmError,
  type LlmChunk,
  type LlmResponse,
  type LlmStream,
} from "./types.ts";

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
export const DEFAULT_MAX_RETRIES = 3;

const retryAfterByError = new WeakMap<LlmError, number>();

class RetryableFinishError extends LlmError {
  readonly response: LlmResponse;

  constructor(response: LlmResponse) {
    const err = response.error;
    super(err?.message ?? "LLM request failed", {
      retryable: err?.retryable ?? true,
      cause: err,
    });
    this.response = response;
    const retryAfterMs = err ? retryAfterByError.get(err) : undefined;
    if (retryAfterMs !== undefined) {
      retryAfterByError.set(this, retryAfterMs);
    }
  }
}

export function parseRetryAfterMs(headers?: Headers): number | undefined {
  if (!headers) return undefined;
  const retryAfterMs = headers.get("retry-after-ms");
  if (retryAfterMs) {
    const parsed = Number.parseFloat(retryAfterMs);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  const retryAfter = headers.get("retry-after");
  if (!retryAfter) return undefined;
  const seconds = Number.parseFloat(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const target = Date.parse(retryAfter);
  return Number.isFinite(target) ? Math.max(0, target - Date.now()) : undefined;
}

export function isRetryableHttpFailure(statusCode?: number, headers?: Headers): boolean {
  const shouldRetry = headers?.get("x-should-retry")?.toLowerCase();
  if (shouldRetry === "true") return true;
  if (shouldRetry === "false") return false;
  if (statusCode === undefined) return true;
  return statusCode === 408 || statusCode === 409 || statusCode === 429 || statusCode >= 500;
}

export function toLlmError(input: {
  readonly message: string;
  readonly statusCode?: number;
  readonly headers?: Headers;
  readonly cause?: unknown;
  readonly retryable?: boolean;
}): LlmError {
  const retryAfterMs = parseRetryAfterMs(input.headers);
  const retryable = input.retryable ?? isRetryableHttpFailure(input.statusCode, input.headers);
  const error = new LlmError(input.message, {
    retryable,
    cause: input.cause,
  });
  if (retryAfterMs !== undefined) {
    retryAfterByError.set(error, retryAfterMs);
  }
  return error;
}

export function withStreamIdleTimeout(
  response: Response,
  idleTimeoutMs: number = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  signal?: AbortSignal,
): Response {
  const body = response.body;
  if (body === null || idleTimeoutMs <= 0) return response;

  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const onAbort = () => {
    clearTimer();
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const wrapped = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal?.aborted) {
        clearTimer();
        signal.removeEventListener("abort", onAbort);
        await reader.cancel().catch(() => {});
        controller.error(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          const err = new Error(`Stream idle timeout after ${idleTimeoutMs}ms`);
          err.name = "TimeoutError";
          void reader.cancel(err).catch(() => {});
          reject(err);
        }, idleTimeoutMs);
      });

      try {
        const result = await Promise.race([reader.read(), timeoutPromise]);
        clearTimer();
        if (result.done) {
          signal?.removeEventListener("abort", onAbort);
          controller.close();
        } else {
          controller.enqueue(result.value);
        }
      } catch (error) {
        clearTimer();
        signal?.removeEventListener("abort", onAbort);
        controller.error(
          timedOut ? new Error(`Stream idle timeout after ${idleTimeoutMs}ms`, { cause: error }) : error,
        );
      }
    },
    async cancel(reason) {
      clearTimer();
      signal?.removeEventListener("abort", onAbort);
      await reader.cancel(reason).catch(() => {});
    },
  });

  return new Response(wrapped, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function waitExtraMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface StartedAttempt {
  readonly stream: LlmStream;
  readonly iterator: AsyncIterator<LlmChunk>;
  readonly firstChunk?: Exclude<LlmChunk, { readonly type: "finish" }>;
  readonly finishResponse?: LlmResponse;
}

export function retryLlmStream(
  createAttempt: () => LlmStream,
  options: {
    readonly maxRetries?: number;
    readonly maxRetryDelayMs?: number;
    readonly signal?: AbortSignal;
    readonly provider?: string;
    readonly model?: string;
  } = {},
): LlmStream {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  let settleResult!: (response: LlmResponse) => void;
  let rejectResult!: (err: unknown) => void;
  const resultPromise = new Promise<LlmResponse>((resolve, reject) => {
    settleResult = resolve;
    rejectResult = reject;
  });
  resultPromise.catch(() => {});

  async function startAttempt(): Promise<StartedAttempt> {
    const stream = createAttempt();
    const iterator = stream[Symbol.asyncIterator]();
    try {
      const first = await iterator.next();
      if (first.done) {
        const response = await stream.result();
        if (response.stopReason === "error" && response.error?.retryable) {
          throw new RetryableFinishError(response);
        }
        return { stream, iterator, finishResponse: response };
      }
      if (first.value.type === "finish") {
        await iterator.return?.().catch(() => {});
        const { response } = first.value;
        if (response.stopReason === "error" && response.error?.retryable) {
          throw new RetryableFinishError(response);
        }
        return { stream, iterator, finishResponse: response };
      }
      return { stream, iterator, firstChunk: first.value };
    } catch (error) {
      await iterator.return?.().catch(() => {});
      if (error instanceof LlmError && !error.retryable) {
        throw new AbortError(error);
      }
      throw error;
    }
  }

  async function* iterate(): AsyncGenerator<LlmChunk> {
    let settled = false;
    let activeStream: LlmStream | undefined;
    let activeIterator: AsyncIterator<LlmChunk> | undefined;
    try {
      let started: StartedAttempt;
      try {
        started = await pRetry(startAttempt, {
          retries: maxRetries,
          minTimeout: 500,
          maxTimeout: 8_000,
          factor: 2,
          randomize: true,
          signal: options.signal,
          async shouldRetry({ error, retryDelay }) {
            if (!(error instanceof LlmError)) return true;
            if (!error.retryable) return false;
            const retryAfterMs = retryAfterByError.get(error);
            if (retryAfterMs !== undefined) {
              if (maxRetryDelayMs > 0 && retryAfterMs > maxRetryDelayMs) return false;
              await waitExtraMs(retryAfterMs - retryDelay, options.signal);
            }
            return true;
          },
        });
      } catch (error) {
        if (error instanceof RetryableFinishError) {
          settled = true;
          settleResult(error.response);
          yield { type: "finish", response: error.response };
          return;
        }
        throw error;
      }

      activeStream = started.stream;
      activeIterator = started.iterator;

      if (started.finishResponse !== undefined) {
        settled = true;
        settleResult(started.finishResponse);
        yield { type: "finish", response: started.finishResponse };
        return;
      }

      if (started.firstChunk !== undefined) {
        yield started.firstChunk;
      }

      while (true) {
        const next = await started.iterator.next();
        if (next.done) break;
        if (next.value.type === "finish") {
          settled = true;
          settleResult(next.value.response);
          yield next.value;
          return;
        }
        yield next.value;
      }

      const response = await started.stream.result();
      settled = true;
      settleResult(response);
      yield { type: "finish", response };
    } catch (error) {
      settled = true;
      rejectResult(error);
      throw error;
    } finally {
      if (!settled) {
        await activeIterator?.return?.().catch(() => {});
        const fallback: LlmResponse = {
          message: AssistantMessage.create({
            content: [],
            provider: options.provider ?? "",
            model: options.model ?? "",
          }),
          stopReason: "aborted",
        };
        const resolved = activeStream
          ? await Promise.race([
              activeStream.result().catch(() => fallback),
              new Promise<LlmResponse>((resolve) => setTimeout(() => resolve(fallback), 50)),
            ])
          : fallback;
        settleResult(resolved);
      }
    }
  }

  const generator = iterate();
  return {
    result: () => resultPromise,
    [Symbol.asyncIterator]() {
      return generator;
    },
  };
}
