```ts
function retryLlmStream(
  createAttempt: () => LlmStream,
  options?: {
    readonly maxRetries?: number;
    readonly maxRetryDelayMs?: number;
    readonly signal?: AbortSignal;
    readonly provider?: string;
    readonly model?: string;
  },
): LlmStream; // retries streaming requests within the first-chunk/prelude boundary (emits a type: "retry" chunk before backoff)

function requestWithImageBudget(
  body: string,
  send: (body: string) => Promise<Response>,
  signal?: AbortSignal | null,
): Promise<Response>; // Omit inline images above 25 MiB until JSON fits 15 MiB; retry image rejections once without images

function withStreamIdleTimeout(response: Response, idleTimeoutMs?: number, signal?: AbortSignal): Response;
function toLlmError(input: {
  readonly message: string;
  readonly statusCode?: number;
  readonly headers?: Headers;
  readonly cause?: unknown;
  readonly retryable?: boolean;
}): LlmError;
function parseRetryAfterMs(headers?: Headers): number | undefined;
function isRetryableHttpFailure(statusCode?: number, headers?: Headers): boolean;

interface UseAgentLoopRetryOptions {
  readonly maxRetries?: number;
  readonly maxRetryDelayMs?: number;
  readonly onRetry?: (event: StreamRetryChunk) => void;
}

// @harness/llm-retry/setups
const useAgentLoopRetryOutputHook: () => void; // resets retry count when model output arrives normally
const useAgentLoopRetryErrorHook: (options?: UseAgentLoopRetryOptions) => void; // attaches backoff recovery for retryable stream/network errors via AgentLoop.hooks.handleError
```
