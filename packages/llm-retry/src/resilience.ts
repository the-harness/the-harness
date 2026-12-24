import {
  AbortedErrorInfo,
  AssistantMessage,
  BlockStartChunk,
  LlmError,
  StreamFinishChunk,
  StreamRetryChunk,
  StreamStartChunk,
  TextDeltaChunk,
  ThinkingDeltaChunk,
  UnknownErrorInfo,
  type LlmChunk,
  type LlmResponse,
  type LlmStream,
} from "@harness/llm";

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
export const DEFAULT_MAX_RETRIES = 3;

class RetryableFinishError extends LlmError {

  constructor(readonly response: LlmResponse) {
    super(response.error ?? "LLM request failed");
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
  const retryable = input.retryable ?? isRetryableHttpFailure(input.statusCode, input.headers);
  const afterMs = parseRetryAfterMs(input.headers);
  return new LlmError(input.message, {
    retry: retryable ? (afterMs !== undefined ? { afterMs } : {}) : undefined,
    cause: input.cause,
  });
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
        const result = await raceAbort(Promise.race([reader.read(), timeoutPromise]), signal);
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
          timedOut
            ? new LlmError(`Stream idle timeout after ${idleTimeoutMs}ms`, {
                retry: {},
                cause: error,
              })
            : error,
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

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function closeIterator(
  iterator: AsyncIterator<unknown> | undefined,
  signal?: AbortSignal,
): Promise<void> {
  const closing = iterator?.return?.().catch(() => {});
  if (!signal?.aborted) await closing;
}

function emptyResponseFinish(response: LlmResponse): RetryableFinishError {
  return new RetryableFinishError({
    ...response,
    error: UnknownErrorInfo.create({
      message: "LLM returned an empty response",
      retry: {},
    }),
  });
}

interface StartedAttempt {
  readonly stream: LlmStream;
  readonly iterator: AsyncIterator<LlmChunk>;
  readonly buffered: readonly LlmChunk[];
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
    const buffered: LlmChunk[] = [];
    const finish = (response: LlmResponse): StartedAttempt => {
      if (response.error instanceof UnknownErrorInfo && response.error.retry !== undefined) {
        throw new RetryableFinishError(response);
      }
      if (response.error === undefined && response.message.content.length === 0) {
        throw emptyResponseFinish(response);
      }
      return { stream, iterator, buffered, finishResponse: response };
    };
    try {
      while (true) {
        const next = await raceAbort(iterator.next(), options.signal);
        if (next.done) return finish(await stream.result());
        const chunk = next.value;
        if (chunk instanceof StreamFinishChunk) {
          await closeIterator(iterator);
          return finish(chunk.response);
        }
        if (chunk instanceof StreamStartChunk) continue;
        buffered.push(chunk);
        if (
          !(chunk instanceof BlockStartChunk) &&
          !((chunk instanceof TextDeltaChunk || chunk instanceof ThinkingDeltaChunk) && !chunk.delta)
        ) {
          return { stream, iterator, buffered };
        }
      }
    } catch (error) {
      await closeIterator(iterator, options.signal);
      throw error;
    }
  }

  async function* iterate(): AsyncGenerator<LlmChunk> {
    let settled = false;
    let activeStream: LlmStream | undefined;
    let activeIterator: AsyncIterator<LlmChunk> | undefined;
    try {
      yield StreamStartChunk.create();
      let started!: StartedAttempt;
      for (let attempt = 0; ; attempt++) {
        try {
          started = await startAttempt();
          break;
        } catch (error) {
          const canRetry =
            !options.signal?.aborted &&
            attempt < maxRetries &&
            (!(error instanceof LlmError) || error.info.retry !== undefined);
          const base = Math.min(500 * 2 ** attempt, 8_000);
          const localDelay = Math.min(Math.round(base * (0.8 + Math.random() * 0.4)), 8_000);
          const afterMs = error instanceof LlmError ? error.info.retry?.afterMs : undefined;
          const delayMs = afterMs !== undefined ? Math.max(localDelay, afterMs) : localDelay;
          if (!canRetry || (maxRetryDelayMs > 0 && delayMs > maxRetryDelayMs)) {
            if (error instanceof RetryableFinishError) {
              settled = true;
              settleResult(error.response);
              yield StreamFinishChunk.create({ response: error.response });
              return;
            }
            throw error;
          }
          yield StreamRetryChunk.create({
            attempt: attempt + 1,
            maxRetries,
            delayMs,
            message: error instanceof Error ? error.message : String(error),
          });
          await waitExtraMs(delayMs, options.signal);
        }
      }

      activeStream = started.stream;
      activeIterator = started.iterator;

      yield* started.buffered;
      if (started.finishResponse !== undefined) {
        settled = true;
        settleResult(started.finishResponse);
        yield StreamFinishChunk.create({ response: started.finishResponse });
        return;
      }

      while (true) {
        const next = await raceAbort(started.iterator.next(), options.signal);
        if (next.done) break;
        if (next.value instanceof StreamFinishChunk) {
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
      yield StreamFinishChunk.create({ response });
    } catch (error) {
      settled = true;
      rejectResult(error);
      throw error;
    } finally {
      if (!settled) {
        await closeIterator(activeIterator, options.signal);
        const fallback: LlmResponse = {
          message: AssistantMessage.create({
            content: [],
            provider: options.provider ?? "",
            model: options.model ?? "",
          }),
          error: AbortedErrorInfo.create({}),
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
