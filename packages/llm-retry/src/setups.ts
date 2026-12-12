import { AgentLoop } from "@harness/agent-loop";
import { defineSetup, inject } from "@harness/di";
import {
  AbortedErrorInfo,
  ContextOverflowErrorInfo,
  StreamRetryChunk,
  type LlmErrorInfo,
} from "@harness/llm";
import { DEFAULT_MAX_RETRIES, DEFAULT_MAX_RETRY_DELAY_MS } from "./resilience.ts";

export interface UseAgentLoopRetryOptions {
  readonly maxRetries?: number;
  readonly maxRetryDelayMs?: number;
  readonly onRetry?: (event: StreamRetryChunk) => void;
}

function isRetryableStreamError(error: LlmErrorInfo, signal: AbortSignal): boolean {
  if (
    signal.aborted ||
    error instanceof AbortedErrorInfo ||
    error instanceof ContextOverflowErrorInfo
  ) {
    return false;
  }
  if (error.retry !== undefined) return true;
  return /econnreset|econnrefused|etimedout|epipe|enotfound|eai_again|socket|stream|terminated|premature close|fetch failed|network/i.test(
    error.message,
  );
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

const retryCounts = new WeakMap<AgentLoop, number>();

export const useAgentLoopRetryOutputHook = defineSetup(() => {
  const loop = inject(AgentLoop);
  loop.hooks.handleOutput.use((input, next) => {
    retryCounts.set(loop, 0);
    return next(input);
  });
});

export const useAgentLoopRetryErrorHook = defineSetup((options: UseAgentLoopRetryOptions = {}) => {
  const loop = inject(AgentLoop);
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

  loop.hooks.handleError.use(async ({ error, signal }, next) => {
    const retryCount = retryCounts.get(loop) ?? 0;

    if (!isRetryableStreamError(error, signal) || retryCount >= maxRetries) {
      retryCounts.set(loop, 0);
      return next();
    }

    const base = Math.min(500 * 2 ** retryCount, 8_000);
    const localDelay = Math.min(Math.round(base * (0.8 + Math.random() * 0.4)), 8_000);
    const afterMs = error.retry?.afterMs;
    const delayMs = afterMs !== undefined ? Math.max(localDelay, afterMs) : localDelay;
    if (maxRetryDelayMs > 0 && delayMs > maxRetryDelayMs) {
      retryCounts.set(loop, 0);
      return next();
    }

    const nextCount = retryCount + 1;
    retryCounts.set(loop, nextCount);
    options.onRetry?.(
      StreamRetryChunk.create({
        attempt: nextCount,
        maxRetries,
        delayMs,
        message: error.message,
      }),
    );
    await waitMs(delayMs, signal);
  });
});
