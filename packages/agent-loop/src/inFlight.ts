import { BatchMeta, type Context, type ContextBatch } from "@harness/context";
import {
  type AssistantMessage,
  type LlmChunk,
  LlmError,
  type LlmResponse,
  type LlmStream,
  MaxTokensErrorInfo,
  mergeStreamChunk,
  StreamFinishChunk,
  type Message,
  MessageMeta,
} from "@harness/llm";
import { z } from "zod";

const InFlightBatchField = BatchMeta.defineField("core:agent-loop:in-flight", z.boolean());
const InFlightMessageField = MessageMeta.defineField("core:agent-loop:in-flight", z.boolean());

export class InFlightStep {
  static async recover(context: Context): Promise<void> {
    const idx = context.pending.messages.findIndex((msg) => msg.meta.get(InFlightMessageField));
    if (idx !== -1) context.pending.messages.splice(idx, 1);
    for await (const head of context.readBackward()) {
      // The head may have moved while it was being read.
      if (head.meta.get(InFlightBatchField) && head.index === context.pending.index - 1) {
        await context.unbatch();
      }
      break;
    }
  }

  private readonly context: Context;
  private readonly signal: AbortSignal;
  private batch: ContextBatch | undefined;
  private draft: AssistantMessage | undefined;
  private response: LlmResponse | undefined;

  constructor(context: Context, signal: AbortSignal) {
    this.context = context;
    this.signal = signal;
  }

  commitBatch(): readonly Message[] {
    this.signal.throwIfAborted();
    this.batch = this.context.batch();
    this.batch.meta.set(InFlightBatchField, true);
    return this.batch.messages;
  }

  merge(chunk: LlmChunk): void {
    this.signal.throwIfAborted();
    if (chunk instanceof StreamFinishChunk) this.response = chunk.response;
    const next = mergeStreamChunk(this.draft, chunk);
    if (!next || next === this.draft) return;
    next.meta.set(InFlightMessageField, true);
    this.setDraft(next);
  }

  async finalize(stream: LlmStream): Promise<LlmResponse> {
    const response = this.response ?? (await stream.result());
    this.signal.throwIfAborted();
    if (response.error !== undefined && !(response.error instanceof MaxTokensErrorInfo)) {
      throw new LlmError(response.error);
    }
    this.setDraft(response.message);
    this.batch?.meta.delete(InFlightBatchField);
    return response;
  }

  async rollback(): Promise<void> {
    this.setDraft(undefined);
    if (this.batch) await this.context.unbatch();
  }

  private setDraft(next: AssistantMessage | undefined): void {
    const pending = this.context.pending.messages;
    const idx = this.draft ? pending.indexOf(this.draft) : -1;
    if (idx === -1) {
      if (next) pending.push(next);
    } else if (next) {
      pending[idx] = next;
    } else {
      pending.splice(idx, 1);
    }
    this.draft = next;
  }
}
