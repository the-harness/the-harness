import { Context } from "@harness/context";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AssistantMessage,
  LlmError,
  LlmService,
  mergeStreamChunk,
  Message,
  type LlmRequest,
  type LlmResponse,
  type LlmChunk,
  type LlmStream,
} from "@harness/llm";
import { variant } from "@harness/variants";
import { ModelSelectionService } from "@harness/model-selection";
import { getCurrentScope, onScopeDispose, shallowRef } from "reactivity";
import {
  SupplementaryField,
  type AgentLoopHooks,
  type HandleOutputInput,
  type LlmInputPayload,
  type LoopStopReason,
  type ReadBatchInput,
} from "./types.ts";

export interface ActiveRun {
  readonly controller: AbortController;
  readonly promise: Promise<LoopStopReason>;
}

export type RunStopReason = "completed" | "max_tokens" | "aborted" | "error";

@variant("core:agent-loop:run-stop")
export class RunStopMessage extends Message {
  declare readonly stopReason: RunStopReason;
  declare readonly message?: string;
}

export class AgentLoop {
  readonly hooks: AgentLoopHooks = {
    shouldSend: new HookSlot<void, boolean>(),
    readBatch: new HookSlot<ReadBatchInput, boolean | Promise<boolean>>(),
    transformContext: new HookSlot<void, Promise<LlmInputPayload>>(),
    stream: new HookSlot<LlmRequest, LlmStream>(),
    streamChunk: new HookSlot<LlmChunk, void>(),
    handleOutput: new HookSlot<HandleOutputInput, Promise<void>>(),
    handleError: new HookSlot<unknown, Promise<void>>(),
  };

  protected readonly context = inject(Context);
  protected readonly llm = inject(LlmService);
  protected readonly modelSelection = inject(ModelSelectionService);
  protected readonly activeRun = shallowRef<ActiveRun | undefined>();
  private readonly owner = getCurrentScope();

  constructor() {
    onScopeDispose(() => {
      this.activeRun.value?.controller.abort();
    });
  }

  get isRunning(): boolean {
    return this.activeRun.value !== undefined;
  }

  shouldSend(): boolean {
    return this.hooks.shouldSend.run(undefined, () => {
      const nonSupplementary = this.context.pending.filter(
        (item) => item.meta.get(SupplementaryField) !== true,
      );
      return this.llm.canSend(nonSupplementary);
    });
  }

  abort(): void {
    this.activeRun.value?.controller.abort();
  }

  run(): Promise<LoopStopReason> {
    if (!this.owner?.active) {
      throw new Error(`agent loop for context '${this.context.id}' has been disposed`);
    }
    if (this.activeRun.value !== undefined) {
      throw new Error(`loop is already running for context '${this.context.id}'`);
    }
    const controller = new AbortController();
    const { promise, resolve, reject } = Promise.withResolvers<LoopStopReason>();
    const run = { controller, promise };
    try {
      this.activeRun.value = run;
    } catch (error) {
      this.activeRun.value = undefined;
      reject(error);
      return promise;
    }
    void this.executeLoop(controller.signal, () => {
      if (this.activeRun.value === run) {
        this.activeRun.value = undefined;
      }
    }).then(resolve, reject);
    return promise;
  }

  protected async defaultTransformContext(): Promise<LlmInputPayload> {
    const messages: Message[] = [];
    for await (const batch of this.context.readBackward()) {
      const shouldContinue = await this.hooks.readBatch.run(
        { batch, messages },
        ({ batch: current, messages: target }) => {
          target.unshift(...current.messages);
          return true;
        },
      );
      if (!shouldContinue) {
        break;
      }
    }
    return { messages };
  }

  protected async executeLoop(signal: AbortSignal, cleanup: () => void): Promise<LoopStopReason> {
    try {
      while (!signal.aborted) {
        const shouldSend = this.shouldSend();
        if (signal.aborted) break;
        if (!shouldSend) {
          this.recordStop("completed");
          return "completed";
        }

        const batch = this.context.batch();
        if (signal.aborted) {
          this.context.unbatch(batch);
          return this.finishAborted();
        }

        let response: LlmResponse | undefined;
        let streamingMessage: AssistantMessage | undefined;
        try {
          const payload = await this.hooks.transformContext.run(undefined, () =>
            this.defaultTransformContext(),
          );
          signal.throwIfAborted();

          const { provider, model, reasoning, temperature, maxTokens } =
            this.modelSelection.current;
          const request: LlmRequest = {
            provider,
            model,
            reasoning,
            temperature,
            maxTokens,
            systemPrompt: payload.systemPrompt,
            tools: payload.tools,
            messages: payload.messages,
            signal,
          };

          signal.throwIfAborted();
          const stream = this.hooks.stream.run(request, (req) => this.llm.stream(req));
          for await (const chunk of stream) {
            if (signal.aborted) break;
            this.hooks.streamChunk.run(chunk, (finalChunk) => {
              const next = mergeStreamChunk(streamingMessage, finalChunk);
              if (next && next !== streamingMessage) {
                const idx = streamingMessage ? this.context.pending.indexOf(streamingMessage) : -1;
                streamingMessage = next;
                if (idx !== -1) {
                  this.context.pending[idx] = streamingMessage;
                } else {
                  this.context.pending.push(streamingMessage);
                }
              }
            });
          }
          response = signal.aborted ? undefined : await stream.result();
          if (response?.stopReason === "error") {
            throw response.error ?? new LlmError("LLM request failed");
          }
        } catch (error) {
          if (streamingMessage !== undefined) {
            const idx = this.context.pending.indexOf(streamingMessage);
            if (idx !== -1) {
              this.context.pending.splice(idx, 1);
            }
          }
          this.context.unbatch(batch);
          if (signal.aborted) {
            return this.finishAborted();
          }
          await this.hooks.handleError.run(error, async (unhandled) => {
            throw unhandled;
          });
          continue;
        }

        if (response === undefined || response.stopReason === "aborted" || signal.aborted) {
          if (streamingMessage !== undefined) {
            const idx = this.context.pending.indexOf(streamingMessage);
            if (idx !== -1) {
              this.context.pending.splice(idx, 1);
            }
          }
          this.context.unbatch(batch);
          return this.finishAborted();
        }
        if (response.stopReason === "max_tokens") {
          if (streamingMessage !== undefined) {
            const idx = this.context.pending.indexOf(streamingMessage);
            if (idx !== -1) {
              this.context.pending.splice(idx, 1);
            }
          }
          this.context.unbatch(batch);
          this.recordStop("max_tokens");
          return "max_tokens";
        }

        const idx = streamingMessage ? this.context.pending.indexOf(streamingMessage) : -1;
        if (idx !== -1) {
          this.context.pending[idx] = response.message;
        } else {
          this.context.pending.push(response.message);
        }

        await this.hooks.handleOutput.run({ response, signal }, () => Promise.resolve());

        if (signal.aborted) {
          return this.finishAborted();
        }
      }
      return this.finishAborted();
    } catch (caught) {
      if (signal.aborted) {
        return this.finishAborted();
      }
      this.recordStop("error", caught instanceof Error ? caught.message : String(caught));
      throw caught;
    } finally {
      cleanup();
    }
  }

  private finishAborted(): "aborted" {
    if (this.owner?.active) this.recordStop("aborted");
    return "aborted";
  }

  private recordStop(stopReason: RunStopReason, message?: string): void {
    const entry = RunStopMessage.create({
      stopReason,
      message,
    });
    entry.meta.set(SupplementaryField, true);
    this.context.pending.push(entry);
  }
}
