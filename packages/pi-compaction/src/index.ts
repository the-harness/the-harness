// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import {
  CompactionNoticeMessage,
  CompactionNoticeService,
  runWithCompactionNotice,
  type CompactionReason,
} from "@harness/compaction-notice";
import { CompactionSliceTable, CompactionUsageSource } from "@harness/compaction-slices";
export { CompactionUsageSource } from "@harness/compaction-slices";
import { Context, type ContextEntry } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { z } from "zod";
import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AssistantMessage,
  ContentMessage,
  DeveloperMessage,
  extractText,
  Message,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  ToolResultMessage,
  UserMessage,
  type LlmUsage,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { ModelService } from "@harness/model";
import { variant } from "@harness/variants";
import { onScopeDispose } from "reactivity";

@variant("core:compaction:summary")
export class CompactionSummaryMessage extends UserMessage.withFields({
  from: z.number(),
  to: z.number(),
  summary: z.string().optional(),
  usage: z.custom<LlmUsage>((v) => typeof v === "object" && v !== null).optional(),
}) {}

const compactionSliceSchema = z.object({
  from: z.number(),
  to: z.number(),
  systemMessages: z.array(SystemMessage.schema()),
  messages: z.array(Message.schema()),
});

export type CompactionSlice = z.infer<typeof compactionSliceSchema>;

export interface CompactionOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly keepRecentTokens?: number;
  readonly reason?: CompactionReason;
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
  readonly tailEntries: readonly ContextEntry[];
  readonly sliceEntry?: ContextEntry;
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
  private readonly notice = optionalInject(CompactionNoticeService);
  readonly slices = new CompactionSliceTable("pi", compactionSliceSchema);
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
      sessionId: this.context.id,
      usageSource: CompactionUsageSource.create({ strategy: "pi" }),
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
    upToIndex: number = this.context.length - 1,
  ): Promise<CompactionSlice | undefined> {
    const { slice } = await this.readActiveWindow(upToIndex);
    return slice;
  }

  async estimateActiveSize(upToIndex: number = this.context.length - 1): Promise<number> {
    return this.hooks.estimateSize.run(upToIndex, (index) => this.defaultEstimateActiveSize(index));
  }

  protected async defaultEstimateActiveSize(upToIndex: number): Promise<number> {
    const { slice, tailEntries } = await this.readActiveWindow(upToIndex);
    const sliceMessages: Message[] = [
      ...(slice?.systemMessages ?? []),
      ...(slice?.messages ?? []),
    ];
    const pendingMessages =
      upToIndex >= this.context.length - 1
        ? this.context.pending
        : [];
    const messages: Message[] = [
      ...sliceMessages,
      ...tailEntries.map((entry) => entry.message),
      ...pendingMessages,
    ];
    return this.contextSize.contextSize(messages);
  }

  async compact(
    throughIndex?: number,
    options?: CompactionOptions,
  ): Promise<CompactionSlice | undefined> {
    if (this.lifetime.signal.aborted) return undefined;
    options?.signal?.throwIfAborted();
    options = { ...options };
    const lastIndex = this.context.length - 1;
    const cutoff =
      throughIndex === undefined
        ? this.findCutPoint(lastIndex, options.keepRecentTokens ?? this.keepRecentTokens)
        : Promise.resolve(Math.min(Math.floor(throughIndex), lastIndex));
    // Resolve the request's range before waiting for another request to finish.
    const resolvedThroughIndex = await cutoff;
    while (this.pendingCompaction !== undefined) {
      const pending = this.pendingCompaction.catch(() => {});
      const signal = options.signal;
      if (signal === undefined) {
        await pending;
      } else {
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          void pending.then(resolve).finally(() => signal.removeEventListener("abort", abort));
          if (signal.aborted) abort();
        });
      }
    }
    options.signal?.throwIfAborted();
    const task = this.runCompact(resolvedThroughIndex, options)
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
      throughIndex ?? (await this.findCutPoint(this.context.length - 1, this.keepRecentTokens));
    if (lifetime.aborted) return undefined;
    if (resolvedThroughIndex < 0) {
      return (await this.readActiveWindow(this.context.length - 1)).slice;
    }
    const { slice, tailEntries, sliceEntry } = await this.readActiveWindow(resolvedThroughIndex);
    const effectiveTail = tailEntries.filter(
      (entry) => !(entry.message instanceof CompactionNoticeMessage),
    );
    if (
      effectiveTail.length === 0 &&
      (slice === undefined || options?.customInstructions === undefined)
    ) {
      return slice;
    }

    if (lifetime.aborted) return undefined;
    const systemMessages = [...(slice?.systemMessages ?? [])];
    const inputMessages: Message[] = [...(slice?.messages ?? [])];
    for (const { message: msg } of effectiveTail) {
      if (msg instanceof SystemMessage) {
        systemMessages.push(msg);
      } else {
        inputMessages.push(msg);
      }
    }

    const tokensBefore = this.notice ? await this.estimateActiveSize() : undefined;
    return runWithCompactionNotice(this.notice, options?.reason, async () => {
      const resultSlice = await this.hooks.run.run(
        { ...options, messages: inputMessages, throughIndex: resolvedThroughIndex },
        async (input) => {
          if (lifetime.aborted) return undefined;
          const messages = await this.summarize(input);
          if (lifetime.aborted) return undefined;
          input.signal?.throwIfAborted();
          const anchorEntry = effectiveTail[effectiveTail.length - 1] ?? sliceEntry;
          const nextSlice: CompactionSlice = {
            from: 0,
            to: anchorEntry!.index,
            systemMessages: [...snapshotSystemPrompt(systemMessages)],
            messages: [...messages],
          };
          this.slices.set(anchorEntry!.message.id, nextSlice);
          return nextSlice;
        },
      );
      if (resultSlice === undefined || lifetime.aborted || !this.notice) {
        return { value: resultSlice };
      }
      const postWindow = await this.readActiveWindow(this.context.length - 1);
      const activeMessages: Message[] = [
        ...(postWindow.slice?.systemMessages ?? []),
        ...(postWindow.slice?.messages ?? []),
        ...postWindow.tailEntries
          .map((entry) => entry.message)
          .filter((msg) => !(msg instanceof CompactionNoticeMessage)),
        ...this.context.pending,
      ];
      const summaryMsg = resultSlice.messages.find(
        (msg): msg is CompactionSummaryMessage => msg instanceof CompactionSummaryMessage,
      );
      const rawText =
        summaryMsg ?? resultSlice.messages.find((msg): msg is ContentMessage => msg instanceof ContentMessage);
      const summary =
        summaryMsg?.summary ??
        (rawText ? extractText(rawText.content).match(/<summary>\s*([\s\S]*?)\s*<\/summary>/)?.[1]?.trim() : undefined);
      return {
        value: resultSlice,
        notice: { summary, tokensBefore, activeMessages },
      };
    });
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
    upToIndex: number = this.context.length - 1,
    keepRecentTokens: number = this.keepRecentTokens,
  ): Promise<number> {
    const slice = await this.latestSlice(upToIndex);
    const minIndex = slice !== undefined ? slice.to + 1 : 0;
    if (upToIndex <= minIndex) {
      return minIndex - 1;
    }
    let accumulated = 0;
    let cutIndex = upToIndex;
    for await (const entry of this.context.readBackward()) {
      if (entry.index > upToIndex) {
        continue;
      }
      if (entry.index < minIndex) {
        break;
      }
      if (entry.message instanceof CompactionNoticeMessage) continue;
      const isValidBoundary = !(entry.message instanceof ToolResultMessage);
      accumulated += this.contextSize.sizeOf(entry.message);
      if (!isValidBoundary) continue;
      cutIndex = entry.index;
      if (accumulated >= keepRecentTokens) break;
    }
    return cutIndex - 1;
  }

  protected async readActiveWindow(upToIndex: number): Promise<ActiveWindow> {
    const tailEntries: ContextEntry[] = [];
    let slice: CompactionSlice | undefined;
    let sliceEntry: ContextEntry | undefined;

    for await (const entry of this.context.readBackward()) {
      if (entry.index > upToIndex) {
        continue;
      }
      const found = await this.slices.get(entry.message.id);
      // Older persisted slices lost their message variants. Reuse the original entries instead.
      if (
        found !== undefined &&
        Number.isInteger(found.to) &&
        found.to === entry.index &&
        found.from === 0 &&
        found.systemMessages.every((message) => message instanceof Message) &&
        found.messages.every((message) => message instanceof Message)
      ) {
        slice = found;
        sliceEntry = entry;
        break;
      }
      tailEntries.push(entry);
    }

    tailEntries.reverse();
    return { slice, tailEntries, sliceEntry };
  }

  formatCompactionSummary(summary: string): string {
    return `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;
  }

  formatBranchSummary(summary: string): string {
    return `The following is a summary of a branch that this conversation came back from:\n\n<summary>\n${summary}\n</summary>`;
  }
}
