import { Context } from "@harness/context";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AbortedErrorInfo,
  LlmErrorInfo,
  type LlmResponse,
  type Message,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { computed, getCurrentScope, onScopeDispose, shallowRef, type ComputedRef } from "reactivity";
import { ConstructContext } from "./constructContext.ts";
import { InFlightStep } from "./inFlight.ts";
import {
  RunErrorMessage,
  SupplementaryField,
  type AgentLoopHooks,
} from "./types.ts";

export class AgentLoop {
  readonly hooks: AgentLoopHooks = {
    constructMessages: new HookSlot(),
    batchMessages: new HookSlot(),
    streamChunk: new HookSlot(),
    handleOutput: new HookSlot(),
    handleError: new HookSlot(),
  };

  protected readonly context = inject(Context);
  protected readonly model = inject(ModelSelectionService);
  protected readonly activeRun = shallowRef<AbortController | undefined>();
  private readonly owner = getCurrentScope();

  constructor() {
    onServiceInit(() => InFlightStep.recover(this.context));
    onScopeDispose(() => this.abort(AbortedErrorInfo.create({})));
  }

  readonly isRunning: ComputedRef<boolean> = computed(() => this.activeRun.value !== undefined);

  shouldSend(): boolean {
    return (
      this.context.pending.messages.some((item) => item.meta.get(SupplementaryField) !== true) &&
      this.model.canSend(this.context.pending.messages)
    );
  }

  abort(reason: LlmErrorInfo): void {
    this.activeRun.value?.abort(reason);
  }

  async run(): Promise<void> {
    if (this.activeRun.value !== undefined) {
      throw new Error(`loop is already running for context '${this.context.id}'`);
    }
    const controller = new AbortController();
    this.activeRun.value = controller;
    try {
      await this.step(controller.signal);
    } finally {
      if (this.activeRun.value === controller) this.activeRun.value = undefined;
    }
  }

  private async step(signal: AbortSignal): Promise<void> {
    try {
      const history = await this.constructHistory(signal);
      const result = await this.request(history, signal);
      if (result instanceof LlmErrorInfo) return await this.handleError(result, signal);
      await this.hooks.handleOutput.run({ response: result, signal }, async () => {});
      signal.throwIfAborted();
    } catch (caught) {
      if (!signal.aborted) throw caught;
      await this.handleError(signal.reason as LlmErrorInfo, signal);
    }
  }

  private async request(
    history: readonly Message[],
    signal: AbortSignal,
  ): Promise<LlmResponse | LlmErrorInfo> {
    const flight = new InFlightStep(this.context, signal);
    try {
      const messages = await this.hooks.batchMessages.run(history, async (h) => [
        ...h,
        ...flight.commitBatch(),
      ]);
      signal.throwIfAborted();
      const stream = this.model.stream({ messages, signal });
      for await (const chunk of stream) {
        await this.hooks.streamChunk.run(chunk, async (chunk) => flight.merge(chunk));
      }
      return await flight.finalize(stream);
    } catch (caught) {
      if (this.owner?.active) await flight.rollback();
      return signal.aborted ? (signal.reason as LlmErrorInfo) : LlmErrorInfo.from(caught);
    }
  }

  private async constructHistory(signal: AbortSignal): Promise<Message[]> {
    const context = new ConstructContext();
    const handleBatch = await this.hooks.constructMessages.run(
      { context, signal },
      async ({ context }) =>
        (batch) =>
          context.prepend(batch.messages),
    );
    for await (const batch of this.context.readBackward()) {
      await handleBatch(batch);
      if (context.done) break;
    }
    return context.toMessages();
  }

  private async handleError(error: LlmErrorInfo, signal: AbortSignal): Promise<void> {
    await this.hooks.handleError.run({ error, signal }, async ({ error }) => {
      if (this.owner?.active) this.context.pending.messages.push(RunErrorMessage.create({ error }));
    });
  }
}
