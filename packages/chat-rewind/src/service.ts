import { AgentLoop } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { ChatQueueService } from "@harness/chat-queue";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import { AbortedErrorInfo, type MessageId, UserMessage } from "@harness/llm";
import { watch } from "reactivity";
import type { ChatRewindOptions } from "./types.ts";

export class ChatRewindService {
  private readonly context = inject(Context);
  private readonly control = optionalInject(ChatControlService);
  private readonly loop = optionalInject(AgentLoop);
  private readonly queue = optionalInject(ChatQueueService);

  private rewinding = false;

  async rewind(options: ChatRewindOptions): Promise<UserMessage> {
    if (this.rewinding) {
      throw new Error("A rewind is already in progress.");
    }
    this.rewinding = true;
    try {
      await this.stopActiveRun();
      const target = await this.findTarget(options.messageId);
      if (!target) {
        throw new Error("The selected message is no longer available to rewind.");
      }
      this.queue?.queueHost.items.splice(0);
      if (target.index >= this.context.length) {
        this.context.pending.splice(this.context.pending.indexOf(target.message));
      } else {
        this.context.pending.splice(0);
        await this.context.reset(target.index, target.message.id);
      }
      this.control?.resume();
      return target.message;
    } finally {
      this.rewinding = false;
    }
  }

  private async stopActiveRun(): Promise<void> {
    const isBusy = () =>
      Boolean(this.control?.isRunning.value) || Boolean(this.loop?.isRunning.value);
    if (!isBusy()) return;

    if (this.control?.isRunning.value) {
      this.control.abort();
    }
    if (this.loop?.isRunning.value) {
      this.loop.abort(AbortedErrorInfo.create({}));
    }

    await new Promise<void>((resolve) => {
      const stop = watch(
        isBusy,
        (busy) => {
          if (!busy) {
            stop();
            resolve();
          }
        },
        { immediate: true, flush: "sync" },
      );
    });
  }

  private async findTarget(
    id: MessageId,
  ): Promise<{ readonly index: number; readonly message: UserMessage } | undefined> {
    const matches = (message: unknown): message is UserMessage =>
      message instanceof UserMessage &&
      message.id === id &&
      message.triggersStep;

    let offset = 0;
    for (const message of this.context.pending) {
      if (matches(message)) {
        return { index: this.context.length + offset, message };
      }
      offset++;
    }
    for await (const entry of this.context.readBackward()) {
      if (matches(entry.message)) {
        return { index: entry.index, message: entry.message };
      }
    }
    return undefined;
  }
}
