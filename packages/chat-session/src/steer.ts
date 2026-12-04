import type { AgentLoop } from "@harness/agent-loop";
import {
  AssistantMessage,
  mergeStreamChunk,
  TextBlock,
  ThinkingBlock,
  type LlmChunk,
  type LlmResponse,
  type LlmStream,
  type UserMessage,
} from "@harness/llm";
import type { SyncedArrayHost } from "@harness/state-sync";
import type { ToolCallService } from "@harness/tool-call";
import { watch } from "reactivity";

class SteerPreemptError extends Error {
  constructor() {
    super("Stream preempted by user steer");
  }
}

function salvageStreamingMessage(
  streamingMessage: AssistantMessage | undefined,
  provider: string,
  model: string,
): AssistantMessage | undefined {
  if (streamingMessage === undefined) return undefined;
  const content = streamingMessage.content.filter(
    (block) =>
      (block instanceof TextBlock && block.text.trim().length > 0) ||
      (block instanceof ThinkingBlock && block.thinking.trim().length > 0),
  );
  if (!content.some((block) => block instanceof TextBlock)) return undefined;
  return AssistantMessage.create({
    id: streamingMessage.id,
    meta: streamingMessage.meta,
    provider,
    model,
    content,
  });
}

function isToolCallChunk(chunk: LlmChunk): boolean {
  return (
    chunk.type === "tool_call_start" ||
    chunk.type === "tool_call_delta" ||
    chunk.type === "tool_call_end"
  );
}

/**
 * Mounts user-layer steer preemption and tool release hooks onto an active run scope.
 * Must be called after `pending.items` is drained in `shouldSend` so the per-step
 * `steerController` resets only after current-step inputs are consumed.
 */
export function useChatSteer(options: {
  readonly loop: AgentLoop;
  readonly toolCall: ToolCallService;
  readonly pending: SyncedArrayHost<UserMessage>;
}): void {
  const { loop, toolCall, pending } = options;
  let steerController = new AbortController();

  watch(
    () => pending.items.length,
    (length) => {
      if (length > 0) steerController.abort(new Error("Steered by user"));
    },
    { flush: "sync" },
  );

  loop.hooks.shouldSend.use((_input, next) => {
    const should = next();
    steerController = new AbortController();
    return should;
  });

  loop.hooks.stream.use((request, next): LlmStream => {
    const stepSteer = steerController;
    const streamController = new AbortController();
    let hasToolCall = false;
    let accumulated: AssistantMessage | undefined;

    const abortOnRunAbort = () => streamController.abort(request.signal?.reason);
    const abortOnSteer = () => {
      if (!hasToolCall) streamController.abort(stepSteer.signal.reason);
    };
    const cleanup = () => {
      request.signal?.removeEventListener("abort", abortOnRunAbort);
      stepSteer.signal.removeEventListener("abort", abortOnSteer);
    };

    request.signal?.addEventListener("abort", abortOnRunAbort, { once: true });
    stepSteer.signal.addEventListener("abort", abortOnSteer, { once: true });
    if (request.signal?.aborted) abortOnRunAbort();
    else if (stepSteer.signal.aborted) abortOnSteer();

    let inner: LlmStream;
    try {
      inner = next({ ...request, signal: streamController.signal });
    } catch (error) {
      cleanup();
      if (!request.signal?.aborted && stepSteer.signal.aborted && !hasToolCall) {
        return {
          async *[Symbol.asyncIterator]() {},
          async result() {
            throw new SteerPreemptError();
          },
        };
      }
      throw error;
    }

    const isSteerPreempted = () =>
      !request.signal?.aborted && stepSteer.signal.aborted && !hasToolCall;

    return {
      async *[Symbol.asyncIterator]() {
        try {
          for await (const chunk of inner) {
            if (isToolCallChunk(chunk)) hasToolCall = true;
            accumulated = mergeStreamChunk(accumulated, chunk) ?? accumulated;
            yield chunk;
            if (streamController.signal.aborted) break;
          }
        } catch (error) {
          if (!isSteerPreempted()) throw error;
        } finally {
          cleanup();
        }
      },
      async result(): Promise<LlmResponse> {
        cleanup();
        if (isSteerPreempted()) {
          const salvaged = salvageStreamingMessage(accumulated, request.provider, request.model);
          if (salvaged !== undefined) {
            return { message: salvaged, stopReason: "stop" };
          }
          throw new SteerPreemptError();
        }
        return inner.result();
      },
    };
  });

  loop.hooks.handleError.use((error, next) => {
    if (error instanceof SteerPreemptError) return Promise.resolve();
    return next(error);
  });

  toolCall.hooks.execute.use((input, next) =>
    next({ ...input, steerSignal: steerController.signal }),
  );
}
