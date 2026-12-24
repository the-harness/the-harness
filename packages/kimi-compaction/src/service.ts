// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import {
  CompactionNoticeMessage,
  CompactionNoticeService,
  runWithCompactionNotice,
  type CompactionReason,
} from "@harness/compaction-notice";
import { CompactionSliceTable, CompactionUsageSource } from "@harness/compaction-slices";
import { Context, type ContextEntry } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { inject, optionalInject } from "@harness/di";
import {
  AssistantMessage,
  ContextOverflowErrorInfo,
  DeveloperMessage,
  Message,
  SystemMessage,
  TextBlock,
  ToolResultMessage,
  UserMessage,
  extractText,
  snapshotSystemPrompt,
  type LlmResponse,
  type LlmUsage,
} from "@harness/llm";
import { KimiTodoService, renderTodoList } from "@harness/kimi-todo";
import { ModelSelectionService } from "@harness/model-selection";
import { ModelContextWindowField, ModelService } from "@harness/model";
import {
  buildSummaryText,
  collectUserMessages,
  createContinuationMessage,
  createElisionMessage,
  createSummaryMessage,
  selectUserMessages,
} from "./handoff.ts";
import { KIMI_COMPACTION_INSTRUCTION } from "./instructions.ts";
import { KimiWireJournal, renderRecoveryFooter } from "./journal.ts";
import { estimateMessageTokens } from "./tokens.ts";
import { z } from "zod";

const kimiCompactionSliceSchema = z.object({
  from: z.number(),
  to: z.number(),
  systemMessages: z.array(SystemMessage.schema()),
  messages: z.array(Message.schema()),
});

export type KimiCompactionSlice = z.infer<typeof kimiCompactionSliceSchema>;

export interface KimiCompactionConfig {
  readonly triggerRatio: number;
  readonly blockRatio: number;
  readonly reservedContextSize: number;
  readonly maxCompactionPerTurn: number;
  readonly maxOverflowCompactionAttempts: number;
  readonly maxRecentMessages: number;
  readonly maxRecentSizeRatio: number;
  readonly userMessageBudgetTokens: number;
  readonly userMessageHeadTokens: number;
  readonly overflowShrinkRatios: readonly number[];
}

export const DEFAULT_KIMI_COMPACTION_CONFIG: KimiCompactionConfig = {
  triggerRatio: 0.85,
  blockRatio: 0.85,
  reservedContextSize: 50_000,
  maxCompactionPerTurn: Number.POSITIVE_INFINITY,
  maxOverflowCompactionAttempts: 3,
  maxRecentMessages: 4,
  maxRecentSizeRatio: 0.2,
  userMessageBudgetTokens: 20_000,
  userMessageHeadTokens: 2_000,
  overflowShrinkRatios: [0.7, 0.5, 0.35],
};

const MAX_SUMMARY_ATTEMPTS = 5;
const MAX_OVERFLOW_SHRINK_ATTEMPTS = 3;

/** Thrown when auto-compaction exceeds the per-turn limit; callers should not treat this as an ignorable compaction failure. */
export class KimiCompactionLimitError extends Error {}

export interface KimiCompactionOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly reason?: CompactionReason;
}

interface ActiveWindow {
  readonly slice: KimiCompactionSlice | undefined;
  readonly tailEntries: readonly ContextEntry[];
}

const INSTRUCTION_VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Matches Kimi Code: append custom instructions to the template end and trim trailing whitespace. */
export function renderCompactionInstruction(customInstruction?: string): string {
  const custom = customInstruction?.trim() ?? "";
  return KIMI_COMPACTION_INSTRUCTION.replace(
    INSTRUCTION_VARIABLE,
    (match: string, name: string) => {
      if (name !== "custom_instruction_block") return match;
      return custom.length > 0 ? `\nOptional user instruction:\n${custom}\n` : "";
    },
  ).trimEnd();
}

interface SummaryResult {
  readonly summary: string;
  readonly usage?: LlmUsage;
}

export class KimiCompactionService {
  readonly config: KimiCompactionConfig;
  protected readonly context = inject(Context);
  protected readonly contextSize = inject(ContextSizeService);
  protected readonly modelSelection = inject(ModelSelectionService);
  protected readonly journal = inject(KimiWireJournal);
  protected readonly todo = optionalInject(KimiTodoService);
  private readonly notice = optionalInject(CompactionNoticeService);
  readonly slices = new CompactionSliceTable("kimi", kimiCompactionSliceSchema);

  private pendingCompaction: Promise<KimiCompactionSlice | undefined> | undefined;
  private autoCompactionsInTurn = 0;
  private lastUserMessageCount = 0;
  consecutiveOverflowRecoveries = 0;

  constructor(options: Partial<KimiCompactionConfig> = {}) {
    this.config = { ...DEFAULT_KIMI_COMPACTION_CONFIG, ...options };
  }

  maxSize(): number {
    return this.modelSelection.model?.get(ModelContextWindowField) ?? 0;
  }

  shouldCompact(usedSize: number, maxSize = this.maxSize()): boolean {
    return this.reachesRatio(usedSize, this.config.triggerRatio, maxSize);
  }

  /** blockRatio only blocks the turn when post-compaction usage still exceeds it; trigger condition matches Kimi. */
  shouldBlock(usedSize: number, maxSize = this.maxSize()): boolean {
    return this.reachesRatio(
      usedSize,
      Math.max(this.config.triggerRatio, this.config.blockRatio),
      maxSize,
    );
  }

  private reachesRatio(usedSize: number, ratio: number, maxSize: number): boolean {
    if (maxSize <= 0) return false;
    return (
      usedSize >= maxSize * ratio ||
      (this.config.reservedContextSize > 0 &&
        this.config.reservedContextSize < maxSize &&
        usedSize + this.config.reservedContextSize >= maxSize)
    );
  }

  /** When triggerRatio differs from blockRatio, Kimi checks compaction early after each step. */
  get checkAfterStep(): boolean {
    return this.config.triggerRatio !== this.config.blockRatio;
  }

  /** Wait for background compaction (including `/compact`-triggered runs) to finish. */
  async settle(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.pendingCompaction === undefined) return;
    if (signal === undefined) {
      await this.pendingCompaction.catch(() => undefined);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingCompaction!
        .catch(() => undefined)
        .finally(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        });
    });
  }

  async latestSlice(
    upToIndex: number = this.context.length - 1,
  ): Promise<KimiCompactionSlice | undefined> {
    return (await this.readActiveWindow(upToIndex)).slice;
  }

  async estimateActiveSize(upToIndex: number = this.context.length - 1): Promise<number> {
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
    options: KimiCompactionOptions = {},
  ): Promise<KimiCompactionSlice | undefined> {
    if (this.pendingCompaction !== undefined) {
      await this.pendingCompaction.catch(() => undefined);
      if (throughIndex === undefined) return this.latestSlice();
    }
    const task = this.runCompact(throughIndex, options)
      .catch((error: unknown) => {
        if (options.reason === "manual" || error instanceof KimiCompactionLimitError) throw error;
        return undefined;
      })
      .finally(() => {
        if (this.pendingCompaction === task) this.pendingCompaction = undefined;
      });
    this.pendingCompaction = task;
    return task;
  }

  private async readActiveWindow(upToIndex: number): Promise<ActiveWindow> {
    const tailEntries: ContextEntry[] = [];
    let slice: KimiCompactionSlice | undefined;
    for await (const entry of this.context.readBackward()) {
      if (entry.index > upToIndex) continue;
      const found = await this.slices.get(entry.message.id);
      if (
        found !== undefined &&
        found.systemMessages.every((message) => message instanceof Message) &&
        found.messages.every((message) => message instanceof Message)
      ) {
        slice = found;
        break;
      }
      tailEntries.push(entry);
    }
    tailEntries.reverse();
    return { slice, tailEntries };
  }

  private async runCompact(
    throughIndex: number | undefined,
    options: KimiCompactionOptions,
  ): Promise<KimiCompactionSlice | undefined> {
    const upToIndex = throughIndex ?? this.context.length - 1;
    if (upToIndex < 0) return undefined;
    const { slice, tailEntries } = await this.readActiveWindow(upToIndex);
    const effectiveTail = tailEntries.filter(
      (entry) => !(entry.message instanceof CompactionNoticeMessage),
    );
    if (effectiveTail.length === 0) return slice;

    const candidate =
      throughIndex ??
      (options.reason === "manual"
        ? effectiveTail.at(-1)!.index
        : this.findSplitIndex(effectiveTail, this.maxSize() * this.config.maxRecentSizeRatio));
    if (candidate === undefined) return slice;
    const floor = slice?.to ?? -1;
    const splitIndex = this.avoidOrphanedToolResults(candidate, effectiveTail, floor);
    if (splitIndex <= floor) return slice;
    const summarized = effectiveTail.filter((entry) => entry.index <= splitIndex);
    if (summarized.length === 0) return slice;

    const allMessages = [
      ...(slice?.messages ?? []),
      ...summarized.map((entry) => entry.message),
    ];
    const systemMessages = snapshotSystemPrompt([
      ...(slice?.systemMessages ?? []),
      ...summarized
        .map((entry) => entry.message)
        .filter((message): message is SystemMessage => message instanceof SystemMessage),
    ]);
    const summaryInput = allMessages.filter(
      (message) =>
        message instanceof UserMessage ||
        message instanceof AssistantMessage ||
        message instanceof ToolResultMessage ||
        message instanceof DeveloperMessage,
    );
    if (summaryInput.length === 0) return slice;
    this.noteTurn(collectUserMessages(allMessages).length);
    if (options.reason !== "manual") {
      if (this.autoCompactionsInTurn >= this.config.maxCompactionPerTurn) {
        throw new KimiCompactionLimitError(
          `Compaction limit exceeded (${String(this.config.maxCompactionPerTurn)})`,
        );
      }
      this.autoCompactionsInTurn += 1;
    }
    const tokensBefore = this.notice ? await this.estimateActiveSize() : undefined;
    return runWithCompactionNotice(this.notice, options.reason, async () => {
      const result = await this.summarize(summaryInput, options);
      if (result === undefined) return { value: slice };

      const summaryText = this.postProcessSummary(result.summary);
      const window = this.journal.record(summaryInput, summaryText);
      const text =
        window === undefined
          ? summaryText
          : `${summaryText}\n\n${renderRecoveryFooter({
              journalPath: this.journal.journalPath,
              windows: this.journal.windows(),
            })}`;

      const selection = selectUserMessages(
        collectUserMessages(summaryInput),
        this.config.userMessageBudgetTokens,
        this.config.userMessageHeadTokens,
      );
      const anchorEntry = summarized.at(-1)!;
      const nextSlice: KimiCompactionSlice = {
        from: 0,
        to: anchorEntry.index,
        systemMessages: [...systemMessages],
        messages: [
          ...selection.head,
          ...(selection.elided ? [createElisionMessage(selection.omittedTokens)] : []),
          ...selection.tail,
          createSummaryMessage({
            from: 0,
            to: summaryInput.length,
            text,
            summary: result.summary,
            usage: result.usage,
          }),
          createContinuationMessage(),
        ],
      };
      this.slices.set(anchorEntry.message.id, nextSlice);
      if (!this.notice) return { value: nextSlice };
      const postWindow = await this.readActiveWindow(this.context.length - 1);
      const activeMessages: Message[] = [
        ...(postWindow.slice?.systemMessages ?? []),
        ...(postWindow.slice?.messages ?? []),
        ...postWindow.tailEntries
          .map((entry) => entry.message)
          .filter((msg) => !(msg instanceof CompactionNoticeMessage)),
        ...this.context.pending,
      ];
      return {
        value: nextSlice,
        notice: { summary: result.summary, tokensBefore, activeMessages },
      };
    });
  }

  /** Keep at least maxRecentMessages recent messages and reach maxRecentSize; split on message boundaries. */
  private findSplitIndex(
    tailEntries: readonly ContextEntry[],
    recentSizeBudget: number,
  ): number | undefined {
    let recentMessages = 0;
    let recentSize = 0;
    let split: number | undefined;
    for (let index = tailEntries.length - 1; index >= 0; index -= 1) {
      const entry = tailEntries[index]!;
      if (!(entry.message instanceof SystemMessage)) {
        recentMessages += 1;
        recentSize += estimateMessageTokens(entry.message);
      }
      if (index > 0 && !(entry.message instanceof ToolResultMessage)) {
        split = tailEntries[index - 1]!.index;
      }
      if (recentMessages >= this.config.maxRecentMessages && recentSize >= recentSizeBudget) break;
    }
    return split;
  }

  /** New user input starts a new turn and resets the per-turn auto-compaction counter. */
  private noteTurn(userMessageCount: number): void {
    if (userMessageCount === this.lastUserMessageCount) return;
    this.lastUserMessageCount = userMessageCount;
    this.autoCompactionsInTurn = 0;
  }

  /** Cut point cannot start with a tool result, otherwise the result loses its corresponding call. */
  private avoidOrphanedToolResults(
    split: number,
    tailEntries: readonly ContextEntry[],
    floor: number,
  ): number {
    let adjusted = split;
    while (adjusted > floor) {
      const next = tailEntries.find((entry) => entry.index === adjusted + 1);
      if (!(next?.message instanceof ToolResultMessage)) break;
      adjusted -= 1;
    }
    return adjusted;
  }

  private postProcessSummary(summary: string): string {
    const trimmed = summary.trim();
    const todos = this.todo?.todos ?? [];
    const body =
      todos.length === 0 ? trimmed : `${trimmed}\n\n${renderTodoList([...todos], "## TODO List")}`;
    return buildSummaryText(body);
  }

  private async summarize(
    messages: readonly Message[],
    options: KimiCompactionOptions,
  ): Promise<SummaryResult | undefined> {
    if (messages.length === 0) return undefined;
    const current = this.modelSelection.current;
    const modelScope = this.modelSelection.modelScope;
    if (current === null || modelScope === undefined) {
      throw new Error(current === null ? "no model selected" : `unknown model '${current}'`);
    }
    const model = modelScope.get(ModelService);
    const instruction = renderCompactionInstruction(options.customInstructions);
    let input = [...messages];
    let attempts = 0;
    let shrinkAttempts = 0;
    let lastError = "The model did not produce a compaction summary";
    while (attempts < MAX_SUMMARY_ATTEMPTS) {
      attempts += 1;
      options.signal?.throwIfAborted();
      const stream = model.stream({
        sessionId: this.context.id,
        usageSource: CompactionUsageSource.create({ strategy: "kimi" }),
        signal: options.signal,
        messages: [
          ...input,
          UserMessage.create({ content: [TextBlock.create({ text: instruction })] }),
        ],
      });
      for await (const _chunk of stream) {
        // Provider streams are lazy; result() only settles once the stream is consumed.
      }
      const response: LlmResponse = await stream.result();
      if (response.error === undefined) {
        const summary = extractText(response.message.content).trim();
        if (summary.length > 0) return { summary, usage: response.usage };
        lastError = "The model did not produce a complete compaction summary";
      } else {
        lastError = response.error.message;
      }
      if (input.length <= 1) break;
      if (response.error instanceof ContextOverflowErrorInfo) {
        if (shrinkAttempts >= MAX_OVERFLOW_SHRINK_ATTEMPTS) break;
        shrinkAttempts += 1;
        input = this.shrinkAfterOverflow(input, shrinkAttempts);
        continue;
      }
      input = dropOldestAndLeadingToolResults(input);
    }
    throw new Error(lastError);
  }

  /** Kimi overflow shrink: keep newest messages within budget using ratios 0.7 / 0.5 / 0.35. */
  private shrinkAfterOverflow(messages: readonly Message[], attempt: number): Message[] {
    const ratios = this.config.overflowShrinkRatios;
    const ratio = ratios[Math.min(attempt - 1, ratios.length - 1)] ?? 0.35;
    let total = 0;
    for (const message of messages) total += estimateMessageTokens(message);
    const budget = Math.floor(total * ratio);
    let start = messages.length;
    let used = 0;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const tokens = estimateMessageTokens(messages[index]!);
      if (used + tokens > budget) break;
      used += tokens;
      start = index;
    }
    if (start === 0) start = 1;
    return dropLeadingToolResults(messages.slice(start));
  }
}

function dropLeadingToolResults(messages: readonly Message[]): Message[] {
  let start = 0;
  while (start < messages.length && messages[start] instanceof ToolResultMessage) start += 1;
  return messages.slice(start);
}

function dropOldestAndLeadingToolResults(messages: readonly Message[]): Message[] {
  return dropLeadingToolResults(messages.slice(1));
}
