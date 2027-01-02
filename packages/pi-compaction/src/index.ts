// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { NoticeMessage } from "@harness/chat-transcript";
import {
  CompactionNoticeMessage,
  CompactionNoticeService,
  runWithCompactionNotice,
  type CompactionReason,
} from "@harness/compaction-notice";
import {
  CompactionSliceTable,
  CompactionUsageSource,
  readSliceWindow,
  type SliceWindow,
} from "@harness/compaction-slices";
import { ModelInput } from "@harness/model-input";
export { CompactionUsageSource } from "@harness/compaction-slices";
import { Context, type ContextEntry } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { z } from "zod";
import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AssistantMessage,
  ContentMessage,
  ContextOverflowErrorInfo,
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
  type ToolCallId,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { ModelContextWindowField, ModelMaxTokensField, ModelService } from "@harness/model";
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
  readonly maxTokens: HookSlot<void, number | undefined>;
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

// A slice anchors at its own entry and covers history from the start; older persisted slices may
// have lost their message variants, in which case the original entries are reused.
function isRestoredSlice(slice: CompactionSlice, entry: ContextEntry): boolean {
  return (
    slice.to === entry.index &&
    slice.from === 0 &&
    [...slice.systemMessages, ...slice.messages].every((message) => message instanceof Message)
  );
}

const SUMMARY_SAFETY_RESERVE_TOKENS = 8192;
const SUMMARY_MAX_OVERFLOW_RETRIES = 5;

class IncompleteCompactionSummaryError extends Error {}

export class PiCompactionService {
  readonly hooks: CompactionHooks = {
    estimateSize: new HookSlot(),
    run: new HookSlot(),
    compact: new HookSlot(),
    maxTokens: new HookSlot(),
  };

  protected readonly context = inject(Context);
  protected readonly contextSize = inject(ContextSizeService);
  protected readonly modelSelection = inject(ModelSelectionService);
  private readonly notice = optionalInject(CompactionNoticeService);
  readonly slices = new CompactionSliceTable("pi", compactionSliceSchema);
  private readonly lifetime = new AbortController();
  keepRecentTokens = 20000;
  autoEnabled = true;
  backgroundTokens = 32768;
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
    let summarizationMessages = sanitizeSummaryToolPairs(this.trimMessagesForSummary(messages));
    const prompt = "Summarize the conversation above into a structured handoff summary.";
    const instructions = options?.customInstructions?.trim();
    const lifetime = this.lifetime.signal;
    const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
    const systemPrompt = SystemMessage.create({
      content: [
        TextBlock.create({
          text: "You are a context summarization assistant. Summarize the conversation concisely, preserving key decisions, goals, file paths, and current progress.",
        }),
      ],
    });
    const instructionMessage = UserMessage.create({
      content: [
        TextBlock.create({
          text: instructions ? `${prompt}\n\nAdditional instructions:\n${instructions}` : prompt,
        }),
      ],
    });
    for (let attempt = 0; ; attempt++) {
      const stream = model.stream({
        sessionId: this.context.id,
        usageSource: CompactionUsageSource.create({ strategy: "pi" }),
        signal,
        messages: [systemPrompt, ...summarizationMessages, instructionMessage],
      });
      // The provider produces chunks lazily, and result() only settles once the stream runs.
      for await (const _chunk of stream) {
      }
      const response = await stream.result();
      signal.throwIfAborted();
      const summary = extractText(response.message.content).trim();
      if (response.error !== undefined || summary.length === 0) {
        const isOverflow =
          response.error !== undefined &&
          (response.error instanceof ContextOverflowErrorInfo ||
            defaultIsContextOverflowError(response.error.message));
        if (
          isOverflow &&
          attempt < SUMMARY_MAX_OVERFLOW_RETRIES &&
          summarizationMessages.length > 1
        ) {
          const dropCount = Math.max(1, Math.ceil(summarizationMessages.length * 0.25));
          summarizationMessages = sanitizeSummaryToolPairs(summarizationMessages.slice(dropCount));
          continue;
        }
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
  }

  private trimMessagesForSummary(messages: readonly Message[]): readonly Message[] {
    if (messages.length <= 1) return messages;
    const modelInfo = this.modelSelection.model;
    const contextWindow = modelInfo?.get(ModelContextWindowField) ?? 0;
    if (contextWindow <= 0) return messages;
    const maxOutputTokens = Math.max(modelInfo?.get(ModelMaxTokensField) ?? 0, 0);
    const inputLimit = contextWindow - maxOutputTokens;
    if (inputLimit <= 0) return messages;
    const rawBudget = Math.min(
      Math.floor(inputLimit * 0.75),
      inputLimit - SUMMARY_SAFETY_RESERVE_TOKENS,
    );
    const budget = rawBudget > 0 ? rawBudget : Math.floor(inputLimit * 0.75);
    if (budget <= 0) return messages;
    let total = 0;
    const kept: Message[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]!;
      const size = this.contextSize.sizeOf(msg);
      if (kept.length > 0 && total + size > budget) break;
      kept.push(msg);
      total += size;
    }
    if (kept.length === messages.length) return messages;
    kept.reverse();
    return sanitizeSummaryToolPairs(kept);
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

  // The committed window the model sees: the latest slice followed by the sanitized newer entries.
  async activeMessages(upToIndex: number = this.context.length - 1): Promise<Message[]> {
    const { slice, tailEntries } = await this.readActiveWindow(upToIndex);
    const tail = tailEntries.map((entry) => entry.message);
    if (slice === undefined) return tail;
    return [...slice.systemMessages, ...slice.messages, ...sanitizeTailMessages(tail)];
  }

  protected async defaultEstimateActiveSize(upToIndex: number): Promise<number> {
    const messages = await this.activeMessages(upToIndex);
    if (upToIndex >= this.context.length - 1) messages.push(...this.context.pending);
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
      (entry) =>
        !(entry.message instanceof CompactionNoticeMessage) &&
        !(entry.message instanceof NoticeMessage),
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
          .filter(
            (msg) => !(msg instanceof CompactionNoticeMessage) && !(msg instanceof NoticeMessage),
          ),
        ...this.context.pending,
      ];
      const summaryMsg = resultSlice.messages.find(
        (msg): msg is CompactionSummaryMessage => msg instanceof CompactionSummaryMessage,
      );
      const rawText =
        summaryMsg ??
        resultSlice.messages.find((msg): msg is ContentMessage => msg instanceof ContentMessage);
      const summary =
        summaryMsg?.summary ??
        (rawText
          ? extractText(rawText.content)
              .match(/<summary>\s*([\s\S]*?)\s*<\/summary>/)?.[1]
              ?.trim()
          : undefined);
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
      if (
        entry.message instanceof CompactionNoticeMessage ||
        entry.message instanceof NoticeMessage
      ) {
        continue;
      }
      const isValidBoundary = !(entry.message instanceof ToolResultMessage);
      accumulated += this.contextSize.sizeOf(entry.message);
      if (!isValidBoundary) continue;
      cutIndex = entry.index;
      if (accumulated >= keepRecentTokens) break;
    }
    return cutIndex - 1;
  }

  protected readActiveWindow(upToIndex: number): Promise<SliceWindow<CompactionSlice>> {
    return readSliceWindow(this.context, this.slices, upToIndex, isRestoredSlice);
  }

  formatCompactionSummary(summary: string): string {
    return `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;
  }

  formatBranchSummary(summary: string): string {
    return `The following is a summary of a branch that this conversation came back from:\n\n<summary>\n${summary}\n</summary>`;
  }
}

function sanitizeSummaryToolPairs(messages: readonly Message[]): Message[] {
  const result: Message[] = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i]!;
    if (msg instanceof ToolResultMessage) {
      i += 1;
      continue;
    }
    if (msg instanceof AssistantMessage) {
      const toolCallIds = new Set<ToolCallId>();
      for (const block of msg.content) {
        if (block instanceof ToolCallBlock) toolCallIds.add(block.id);
      }
      if (toolCallIds.size > 0) {
        const matchedResults: ToolResultMessage[] = [];
        const seenResultIds = new Set<ToolCallId>();
        let j = i + 1;
        while (j < messages.length && messages[j] instanceof ToolResultMessage) {
          const tr = messages[j] as ToolResultMessage;
          if (toolCallIds.has(tr.toolCallId) && !seenResultIds.has(tr.toolCallId)) {
            matchedResults.push(tr);
            seenResultIds.add(tr.toolCallId);
          }
          j += 1;
        }
        const filteredContent = msg.content.filter(
          (block) => !(block instanceof ToolCallBlock) || seenResultIds.has(block.id),
        );
        if (filteredContent.length > 0) {
          if (filteredContent.length === msg.content.length) {
            result.push(msg);
          } else {
            const nextMsg = Object.create(Object.getPrototypeOf(msg)) as AssistantMessage;
            Object.assign(nextMsg, msg, { content: filteredContent });
            result.push(nextMsg);
          }
          result.push(...matchedResults);
        }
        i = j;
        continue;
      }
    }
    result.push(msg);
    i += 1;
  }
  return result;
}

function sanitizeTailMessages(messages: readonly Message[]): Message[] {
  const systemMessages: Message[] = [];
  let start = 0;
  while (start < messages.length) {
    const message = messages[start]!;
    if (message instanceof SystemMessage) {
      systemMessages.push(message);
    } else if (!(message instanceof ToolResultMessage)) {
      break;
    }
    start += 1;
  }
  const sliced = messages.slice(start);
  if (sliced.length > 0 && sliced[0] instanceof AssistantMessage) {
    const first = sliced[0];
    const resolvedIds = new Set<ToolCallId>();
    for (let i = 1; i < sliced.length; i++) {
      const msg = sliced[i]!;
      if (msg instanceof AssistantMessage) break;
      if (msg instanceof ToolResultMessage) {
        resolvedIds.add(msg.toolCallId);
      }
    }
    const filteredContent = first.content.filter(
      (block) => !(block instanceof ToolCallBlock) || resolvedIds.has(block.id),
    );
    if (filteredContent.length === 0) {
      return [...systemMessages, ...sliced.slice(1)];
    }
    if (filteredContent.length !== first.content.length) {
      const nextFirst = Object.create(Object.getPrototypeOf(first)) as AssistantMessage;
      Object.assign(nextFirst, first, { content: filteredContent });
      sliced[0] = nextFirst;
    }
  }
  return [...systemMessages, ...sliced];
}

export class PiModelInput extends ModelInput {
  private readonly compaction = inject(PiCompactionService);

  protected override async load(signal: AbortSignal): Promise<Message[]> {
    const compaction = this.compaction;
    const maxTokens = compaction.hooks.maxTokens.run(undefined, () => undefined);
    if (compaction.autoEnabled && maxTokens !== undefined && this.context.length > 1) {
      const activeSize = await compaction.estimateActiveSize();
      if (activeSize > maxTokens) {
        await compaction.compact(undefined, { reason: "threshold", signal });
      } else if (
        compaction.backgroundTokens > 0 &&
        activeSize > maxTokens - compaction.backgroundTokens
      ) {
        void compaction.compact(undefined, { reason: "threshold" }).catch(() => {});
      }
    }
    return compaction.activeMessages();
  }
}
