// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { RunErrorMessage } from "@harness/agent-loop";
import { BatchMeta, Context, type ContextBatch } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { z } from "zod";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AssistantMessage,
  DeveloperMessage,
  extractText,
  Message,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type LlmUsage,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { ModelService } from "@harness/model";
import { variant } from "@harness/variants";
import { onScopeDispose } from "reactivity";

@variant("core:compaction:summary")
export class CompactionSummaryMessage extends UserMessage {
  declare readonly from: number;
  declare readonly to: number;
  declare readonly summary?: string;
  declare readonly usage?: LlmUsage;
}

const compactionSliceSchema = z.object({
  from: z.number(),
  to: z.number(),
  systemMessages: z.array(SystemMessage.schema()),
  messages: z.array(Message.schema()),
});

export type CompactionSlice = z.infer<typeof compactionSliceSchema>;

export const CompactionSliceField = BatchMeta.defineField(
  "core:compaction:slice",
  compactionSliceSchema,
);

export interface CompactionOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly reason?: "manual" | "threshold" | "overflow";
}

export interface CompactionInput extends CompactionOptions {
  readonly messages: readonly Message[];
  readonly throughIndex: number;
}

/** Extensible. */
export interface CompactionHooks {
  readonly estimateSize: HookSlot<number, Promise<number>>;
  readonly run: HookSlot<CompactionInput, Promise<CompactionSlice | undefined>>;
  readonly compact: HookSlot<CompactionInput, Promise<readonly Message[]>>;
}

export interface UseCompactionOptions {
  readonly maxTokens?: number;
  readonly keepRecentTokens?: number;
  readonly backgroundTokens?: number;
}

const CONTEXT_OVERFLOW_PATTERNS = [
  /context[_\s-]?length/i,
  /context[_\s-]?window/i,
  /maximum context/i,
  /prompt is too long/i,
  /too many tokens/i,
  /token limit/i,
];

export function defaultIsContextOverflowError(errorMessage: string): boolean {
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(errorMessage));
}

interface ActiveWindow {
  readonly slice: CompactionSlice | undefined;
  readonly tailBatches: readonly ContextBatch[];
}

class IncompleteCompactionSummaryError extends Error {}

export class PiCompactionService {
  readonly hooks: CompactionHooks = {
    estimateSize: new HookSlot(),
    run: new HookSlot(),
    compact: new HookSlot(),
  };

  protected readonly context = inject(Context);
  protected readonly contextSize = inject(ContextSizeService);
  protected readonly modelSelection = inject(ModelSelectionService);
  private readonly lifetime = new AbortController();
  keepRecentTokens = 20000;
  autoEnabled = true;
  maxActiveTokens: number | undefined = undefined;
  backgroundTokens: number | undefined = undefined;
  protected pendingCompaction: Promise<CompactionSlice | undefined> | undefined;

  constructor() {
    onScopeDispose(() => this.lifetime.abort());
  }

  protected async defaultSummarize(
    messages: readonly Message[],
    options?: CompactionOptions & { readonly throughIndex: number },
  ): Promise<Message> {
    const current = this.modelSelection.current;
    const modelScope = this.modelSelection.modelScope;
    if (current === null || modelScope === undefined) {
      throw new Error(current === null ? "no model selected" : `unknown model '${current}'`);
    }
    const model = modelScope.get(ModelService);
    const prompt = "Summarize the conversation above into a structured handoff summary.";
    const instructions = options?.customInstructions?.trim();
    const lifetime = this.lifetime.signal;
    const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
    const stream = model.stream({
      signal,
      messages: [
        SystemMessage.create({
          content: [
            TextBlock.create({
              text: "You are a context summarization assistant. Summarize the conversation concisely, preserving key decisions, goals, file paths, and current progress.",
            }),
          ],
        }),
        ...messages,
        UserMessage.create({
          content: [
            TextBlock.create({
              text: instructions
                ? `${prompt}\n\nAdditional instructions:\n${instructions}`
                : prompt,
            }),
          ],
        }),
      ],
    });
    // The provider produces chunks lazily, and result() only settles once the stream runs.
    for await (const _chunk of stream) {
    }
    const response = await stream.result();
    signal.throwIfAborted();
    const summary = extractText(response.message.content).trim();
    if (response.error !== undefined || summary.length === 0) {
      throw new IncompleteCompactionSummaryError(
        response.error?.message ?? "The model did not produce a complete compaction summary",
      );
    }
    return CompactionSummaryMessage.create({
      from: 0,
      to: options?.throughIndex ?? 0,
      summary,
      usage: response.usage,
      content: [TextBlock.create({ text: this.formatCompactionSummary(summary) })],
    });
  }

  async latestSlice(
    upToIndex: number = this.context.pending.index - 1,
  ): Promise<CompactionSlice | undefined> {
    const { slice } = await this.readActiveWindow(upToIndex);
    return slice;
  }

  async estimateActiveSize(upToIndex: number = this.context.pending.index - 1): Promise<number> {
    return this.hooks.estimateSize.run(upToIndex, (index) => this.defaultEstimateActiveSize(index));
  }

  protected async defaultEstimateActiveSize(upToIndex: number): Promise<number> {
    const { slice, tailBatches } = await this.readActiveWindow(upToIndex);
    let total = 0;
    if (slice !== undefined) {
      for (const sys of slice.systemMessages) {
        total += this.contextSize.sizeOf(sys);
      }
      for (const msg of slice.messages) {
        total += this.contextSize.sizeOf(msg);
      }
    }
    for (const batch of tailBatches) {
      for (const msg of batch.messages) {
        total += this.contextSize.sizeOf(msg);
      }
    }
    return total;
  }

  async compact(
    throughIndex?: number,
    options?: CompactionOptions,
  ): Promise<CompactionSlice | undefined> {
    if (this.lifetime.signal.aborted) return undefined;
    options?.signal?.throwIfAborted();
    if (this.pendingCompaction !== undefined) {
      if (
        options === undefined ||
        (options.reason === "threshold" &&
          !options.signal &&
          options.customInstructions === undefined &&
          throughIndex === undefined)
      ) {
        return this.pendingCompaction;
      }
      await this.pendingCompaction.catch(() => {});
      return this.compact(throughIndex, options);
    }
    const task = this.runCompact(throughIndex, options)
      .then((slice) => (this.lifetime.signal.aborted ? undefined : slice))
      .catch((error: unknown) => {
        if (
          this.lifetime.signal.aborted ||
          (options?.reason !== "manual" && error instanceof IncompleteCompactionSummaryError)
        ) {
          return undefined;
        }
        throw error;
      })
      .finally(() => {
        if (this.pendingCompaction === task) {
          this.pendingCompaction = undefined;
        }
      });
    this.pendingCompaction = task;
    return task;
  }

  protected async runCompact(
    throughIndex?: number,
    options?: CompactionOptions,
  ): Promise<CompactionSlice | undefined> {
    const lifetime = this.lifetime.signal;
    options?.signal?.throwIfAborted();
    const resolvedThroughIndex =
      throughIndex ?? (await this.findCutPoint(this.context.pending.index - 1, this.keepRecentTokens));
    if (lifetime.aborted) return undefined;
    if (resolvedThroughIndex < 0) {
      return (await this.readActiveWindow(this.context.pending.index - 1)).slice;
    }
    const { slice, tailBatches } = await this.readActiveWindow(resolvedThroughIndex);
    if (tailBatches.length === 0) {
      return slice;
    }

    if (lifetime.aborted) return undefined;
    const systemMessages = [...(slice?.systemMessages ?? [])];
    const inputMessages: Message[] = [...(slice?.messages ?? [])];
    for (const batch of tailBatches) {
      for (const msg of batch.messages) {
        if (msg instanceof SystemMessage) {
          systemMessages.push(msg);
        } else if (!(msg instanceof RunErrorMessage)) {
          inputMessages.push(msg);
        }
      }
    }

    return this.hooks.run.run(
      { ...options, messages: inputMessages, throughIndex: resolvedThroughIndex },
      async (input) => {
        if (lifetime.aborted) return undefined;
        const messages = await this.summarize(input);
        if (lifetime.aborted) return undefined;
        input.signal?.throwIfAborted();
        const nextSlice: CompactionSlice = {
          from: 0,
          to: resolvedThroughIndex,
          systemMessages: snapshotSystemPrompt(systemMessages),
          messages,
        };
        tailBatches[tailBatches.length - 1]!.meta.set(CompactionSliceField, nextSlice);
        return nextSlice;
      },
    );
  }

  protected summarize(input: CompactionInput): Promise<readonly Message[]> {
    return this.hooks.compact.run(input, async (input) => {
      const summarizable = input.messages.filter(
        (msg) =>
          msg instanceof UserMessage ||
          msg instanceof AssistantMessage ||
          msg instanceof ToolResultMessage ||
          msg instanceof DeveloperMessage,
      );
      const summary = await this.defaultSummarize(summarizable, input);
      return [summary];
    });
  }

  protected async findCutPoint(
    upToIndex: number = this.context.pending.index - 1,
    keepRecentTokens: number = this.keepRecentTokens,
  ): Promise<number> {
    const slice = await this.latestSlice(upToIndex);
    const minIndex = slice !== undefined ? slice.to + 1 : 0;
    if (upToIndex <= minIndex) {
      return minIndex - 1;
    }
    let accumulated = 0;
    let cutBatchIndex = upToIndex;
    for await (const batch of this.context.readBackward()) {
      if (batch.index > upToIndex) {
        continue;
      }
      if (batch.index < minIndex) {
        break;
      }
      const isValidBoundary =
        batch.messages.length > 0 && !(batch.messages[0] instanceof ToolResultMessage);
      for (const msg of batch.messages) {
        accumulated += this.contextSize.sizeOf(msg);
      }
      if (!isValidBoundary) continue;
      cutBatchIndex = batch.index;
      if (accumulated >= keepRecentTokens) break;
    }
    return cutBatchIndex - 1;
  }

  protected async readActiveWindow(upToIndex: number): Promise<ActiveWindow> {
    const tailBatches: ContextBatch[] = [];
    let slice: CompactionSlice | undefined;

    for await (const batch of this.context.readBackward()) {
      if (batch.index > upToIndex) {
        continue;
      }
      const found = batch.meta.get(CompactionSliceField);
      // Older persisted slices lost their message variants. Reuse the original batches instead.
      if (
        found !== undefined &&
        found.systemMessages.every((message) => message instanceof Message) &&
        found.messages.every((message) => message instanceof Message)
      ) {
        slice = found;
        break;
      }
      tailBatches.push(batch);
    }

    tailBatches.reverse();
    return { slice, tailBatches };
  }

  formatCompactionSummary(summary: string): string {
    return `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;
  }

  formatBranchSummary(summary: string): string {
    return `The following is a summary of a branch that this conversation came back from:\n\n<summary>\n${summary}\n</summary>`;
  }
}
