import { Context } from "@harness/context";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { Message } from "@harness/llm";

// Extensible: hooks are effect-scoped; presets subclass ModelInput to change how the window loads.
export interface ModelInputHooks {
  // Before next(): write additions into context.pending against the window; they must be
  // idempotent, since build() also runs without committing (e.g. side questions) and whatever
  // stays in pending is sent by the next step. next(): returns the window plus pending, committing
  // pending when the build is a step. After next(): reshape the request only.
  readonly build: HookSlot<readonly Message[], Promise<readonly Message[]>>;
}

export interface ModelInputBuildOptions {
  readonly commit?: boolean;
}

// Turns the committed Context into the messages of one model request.
export class ModelInput {
  readonly hooks: ModelInputHooks = {
    build: new HookSlot(),
  };

  protected readonly context = inject(Context);

  // Only an agent loop step commits pending. Without commit, idempotent effects still apply:
  // load() may compact, and injections stay in pending for the next step.
  async build(signal: AbortSignal, options?: ModelInputBuildOptions): Promise<Message[]> {
    const commit = options?.commit ?? true;
    const window = await this.load(signal);
    signal.throwIfAborted();
    const messages = await this.hooks.build.run(window, async (current) => {
      signal.throwIfAborted();
      return [...current, ...(commit ? this.context.commit() : this.context.pending)];
    });
    return [...messages];
  }

  protected async load(signal: AbortSignal): Promise<Message[]> {
    const messages: Message[] = [];
    for await (const entry of this.context.readBackward()) {
      signal.throwIfAborted();
      messages.push(entry.message);
    }
    return messages.reverse();
  }
}
