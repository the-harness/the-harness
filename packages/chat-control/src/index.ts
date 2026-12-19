import { AgentLoop, StopField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { inject } from "@harness/di";
import {
  AbortedErrorInfo,
  BlockChunk,
  type LlmChunk,
  type LlmResponse,
  Message,
  StreamRetryChunk,
  StreamStartChunk,
  UserMessage,
  extractText,
} from "@harness/llm";
import { HookSlot } from "@harness/hooks";
import { SyncedValueHost } from "@harness/state-sync";
import { variant } from "@harness/variants";
import { computed, effectScope, onScopeDispose, watch, type ComputedRef } from "reactivity";

@variant("core:chat-session:stop-steered")
export class SteeredStopReason extends AbortedErrorInfo {}

export function isPendingUserInput(message: Message): message is UserMessage {
  return message instanceof UserMessage && message.triggersStep;
}

// Extensible interface: cross-service reactions to the loop going quiet register here instead of
// observing activity themselves. Noted in README.md.
export interface ChatControlHooks {
  idle: HookSlot<void>; // runs once each time the loop stops producing output
}

export class ChatControlService {
  /** @internal Settles waiters when the service is disposed mid-run. */
  readonly lifetime = new AbortController();
  readonly hooks: ChatControlHooks = { idle: new HookSlot() };
  readonly active = new SyncedValueHost<boolean>(false);
  readonly notice = new SyncedValueHost<string>("");
  readonly isRunning: ComputedRef<boolean> = computed(() => this.active.value);

  constructor() {
    onScopeDispose(() => this.lifetime.abort());
  }

  private readonly loop = inject(AgentLoop);
  private readonly context = inject(Context);
  private failure: string | undefined;
  private reply: string | undefined;
  // Steering cancels this step's release signal, and preempts the step until it streams output.
  private steerController = new AbortController();
  private stepStreamed = false;

  get steerSignal(): AbortSignal {
    return this.steerController.signal;
  }

  abort(): boolean {
    if (!this.isRunning.value) return false;
    const reason = AbortedErrorInfo.create({});
    if (this.context.state.get(StopField) === undefined) {
      this.context.state.set(StopField, reason);
    }
    this.loop.abort(reason);
    return true;
  }

  resume(): void {
    this.context.state.delete(StopField);
  }

  steer(): void {
    if (!this.isRunning.value) return;
    this.steerController.abort(new Error("Steered by user"));
    if (!this.stepStreamed) {
      this.loop.abort(SteeredStopReason.create({ message: "Steered by user" }));
    }
  }

  beginStep(): void {
    this.steerController = new AbortController();
    this.stepStreamed = false;
  }

  beginActivity(): void {
    this.failure = undefined;
    this.reply = undefined;
    this.active.value = true;
    this.notice.value = "";
  }

  observeChunk(chunk: LlmChunk): void {
    if (chunk instanceof StreamStartChunk) return;
    if (chunk instanceof StreamRetryChunk) {
      this.setRetryNotice(chunk);
      return;
    }
    this.stepStreamed = true;
    if (chunk instanceof BlockChunk && this.notice.value) {
      this.notice.value = "";
    }
  }

  setRetryNotice(event: StreamRetryChunk): void {
    const seconds = Math.max(1, Math.ceil(event.delayMs / 1000));
    this.notice.value = `Retrying (${event.attempt}/${event.maxRetries}) in ${seconds}s: ${event.message}`;
  }

  recordOutput(response: LlmResponse): void {
    if (response.error) {
      this.failure = response.error.message;
      return;
    }
    const text = extractText(response.message.content);
    if (text.trim()) this.reply = text;
  }

  recordFailure(message: string): void {
    this.failure = message;
  }

  endActivity(): void {
    const stop = this.context.state.get(StopField);
    const aborted = stop instanceof AbortedErrorInfo;
    if (stop !== undefined && !aborted && stop.message) this.failure = stop.message;
    const returned = this.context.pending.some(isPendingUserInput);
    this.hooks.idle.run(undefined);
    if (this.loop.shouldSend()) return;
    this.active.value = false;
    this.notice.value =
      this.failure === undefined
        ? ""
        : `Request failed: ${this.failure}${returned ? " — message returned to queue." : ""}`;
  }

  // Resolves once the loop has nothing left to produce for the registered input: activity goes
  // true and then false. Register before sending input; an abort or dispose settles it early.
  waitForIdle(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const scope = effectScope();
      let seenActive = this.active.value;
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        scope.stop();
        signal?.removeEventListener("abort", onAbort);
        this.lifetime.signal.removeEventListener("abort", onDispose);
        resolve();
      };
      const onAbort = (): void => finish();
      const onDispose = (): void => finish();
      if (signal?.aborted || this.lifetime.signal.aborted) {
        resolve();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.lifetime.signal.addEventListener("abort", onDispose, { once: true });
      scope.run(() => {
        watch(
          () => this.active.value,
          (active) => {
            if (active) seenActive = true;
            else if (seenActive) finish();
          },
          { flush: "sync" },
        );
      });
    });
  }
}
