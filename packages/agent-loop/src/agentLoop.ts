import { Context } from "@harness/context";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AbortedErrorInfo,
  LlmErrorInfo,
  type LlmResponse,
} from "@harness/llm";
import { ModelInput } from "@harness/model-input";
import { ModelSelectionService } from "@harness/model-selection";
import { computed, getCurrentScope, onScopeDispose, shallowRef, type ComputedRef } from "reactivity";
import { InFlightStep } from "./inFlight.ts";
import { AgentLoopUsageSource, StopField, type AgentLoopHooks } from "./types.ts";

export class AgentLoop {
  readonly hooks: AgentLoopHooks = {
    streamChunk: new HookSlot(),
    handleOutput: new HookSlot(),
    handleError: new HookSlot(),
  };

  protected readonly context = inject(Context);
  protected readonly model = inject(ModelSelectionService);
  protected readonly input = inject(ModelInput);
  protected readonly activeRun = shallowRef<AbortController | undefined>();
  private readonly owner = getCurrentScope();

  constructor() {
    onServiceInit(() => InFlightStep.recover(this.context));
    onScopeDispose(() => this.abort(AbortedErrorInfo.create({})));
  }

  readonly isRunning: ComputedRef<boolean> = computed(() => this.activeRun.value !== undefined);

  shouldSend(): boolean {
    return (
      this.context.state.get(StopField) === undefined &&
      this.context.pending.some((message) => message.triggersStep)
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
    } catch (caught) {
      if (this.owner?.active) {
        this.context.state.set(
          StopField,
          controller.signal.aborted
            ? (controller.signal.reason as LlmErrorInfo)
            : LlmErrorInfo.from(caught),
        );
      }
      throw caught;
    } finally {
      if (this.activeRun.value === controller) this.activeRun.value = undefined;
    }
  }

  private async step(signal: AbortSignal): Promise<void> {
    const flight = new InFlightStep(this.context, signal);
    try {
      const result = await this.request(signal, flight);
      if (result instanceof LlmErrorInfo) return this.handleError(result, signal);
      await this.hooks.handleOutput.run({ response: result, signal }, async () => {});
      signal.throwIfAborted();
      flight.commit();
    } catch (caught) {
      const error = signal.aborted ? (signal.reason as LlmErrorInfo) : LlmErrorInfo.from(caught);
      if (this.owner?.active) await flight.abandon(error);
      if (!signal.aborted) throw caught;
      await this.handleError(error, signal);
    }
  }

  private async request(
    signal: AbortSignal,
    flight: InFlightStep,
  ): Promise<LlmResponse | LlmErrorInfo> {
    try {
      flight.begin();
      const messages = await this.input.build(signal);
      signal.throwIfAborted();
      const stream = this.model.stream({
        messages,
        signal,
        usageSource: AgentLoopUsageSource.create(),
      });
      for await (const chunk of stream) {
        signal.throwIfAborted();
        await this.hooks.streamChunk.run(chunk, async (chunk) => flight.merge(chunk));
      }
      return await flight.finalize(stream);
    } catch (caught) {
      const error = signal.aborted ? (signal.reason as LlmErrorInfo) : LlmErrorInfo.from(caught);
      if (this.owner?.active) await flight.abandon(error);
      return error;
    }
  }

  private async handleError(error: LlmErrorInfo, signal: AbortSignal): Promise<void> {
    await this.hooks.handleError.run({ error, signal }, async ({ error }) => {
      if (this.owner?.active) this.context.state.set(StopField, error);
    });
  }
}
