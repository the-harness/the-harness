// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { Context, type ContextBatch, BatchMeta } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { inject, optionalInject } from "@harness/di";
import { RunStopMessage } from "@harness/agent-loop";
import {
  AssistantMessage,
  DeveloperMessage,
  LlmService,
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

export const KimiCompactionSliceField = BatchMeta.defineField(
  "core:kimi-compaction:slice",
  kimiCompactionSliceSchema,
);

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

/** 自动压缩次数超过单轮上限时抛出，调用方不应把它当成可忽略的压缩失败。 */
export class KimiCompactionLimitError extends Error {}

const CONTEXT_OVERFLOW_PATTERNS = [
  /context[_\s-]?length/i,
  /context[_\s-]?window/i,
  /maximum context/i,
  /prompt is too long/i,
  /too many tokens/i,
  /token limit/i,
];

export function isContextOverflowError(message: string): boolean {
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message));
}

export interface KimiCompactionOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly reason?: "manual" | "threshold" | "overflow";
}

interface ActiveWindow {
  readonly slice: KimiCompactionSlice | undefined;
  readonly tailBatches: readonly ContextBatch[];
}

const INSTRUCTION_VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** 与 Kimi Code 相同：附加指令插入模板末尾，并去掉尾部空白。 */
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

/**
 * Kimi Code 的完整压缩：保留用户消息原文、省略提示、摘要（含 TODO 与恢复脚注）、
 * 完成提醒，切片存进最后被替换的批次。
 */
export class KimiCompactionService {
  readonly config: KimiCompactionConfig;
  protected readonly context = inject(Context);
  protected readonly contextSize = inject(ContextSizeService);
  protected readonly llm = inject(LlmService);
  protected readonly modelSelection = inject(ModelSelectionService);
  protected readonly journal = inject(KimiWireJournal);
  protected readonly todo = optionalInject(KimiTodoService);

  private pendingCompaction: Promise<KimiCompactionSlice | undefined> | undefined;
  private autoCompactionsInTurn = 0;
  private lastUserMessageCount = 0;

  constructor(options: Partial<KimiCompactionConfig> = {}) {
    this.config = { ...DEFAULT_KIMI_COMPACTION_CONFIG, ...options };
  }

  maxSize(): number {
    const selection = this.modelSelection.current;
    const model = this.llm.models.find(
      (item) => item.provider === selection.provider && item.id === selection.model,
    );
    return model?.contextWindow ?? 0;
  }

  shouldCompact(usedSize: number, maxSize = this.maxSize()): boolean {
    return this.reachesRatio(usedSize, this.config.triggerRatio, maxSize);
  }

  /** blockRatio 只约束「压缩后仍超过该比例」时阻塞一轮；触发条件与 Kimi 相同。 */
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

  /** triggerRatio 与 blockRatio 不一致时，Kimi 会在每步结束后提前检查压缩。 */
  get checkAfterStep(): boolean {
    return this.config.triggerRatio !== this.config.blockRatio;
  }

  /** 等待后台（含 /compact 触发的）压缩结束。 */
  async settle(): Promise<void> {
    if (this.pendingCompaction !== undefined) {
      await this.pendingCompaction.catch(() => undefined);
    }
  }

  async latestSlice(
    upToIndex: number = this.context.batchCount - 1,
  ): Promise<KimiCompactionSlice | undefined> {
    return (await this.readActiveWindow(upToIndex)).slice;
  }

  async estimateActiveSize(upToIndex: number = this.context.batchCount - 1): Promise<number> {
    const { slice, tailBatches } = await this.readActiveWindow(upToIndex);
    let total = 0;
    for (const message of slice?.systemMessages ?? []) total += this.contextSize.sizeOf(message);
    for (const message of slice?.messages ?? []) total += this.contextSize.sizeOf(message);
    for (const batch of tailBatches) {
      for (const message of batch.messages) total += this.contextSize.sizeOf(message);
    }
    for (const message of this.context.pending) total += this.contextSize.sizeOf(message);
    return total;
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
    const tailBatches: ContextBatch[] = [];
    let slice: KimiCompactionSlice | undefined;
    for await (const batch of this.context.readBackward()) {
      if (batch.index > upToIndex) continue;
      const found = batch.meta.get(KimiCompactionSliceField);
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

  private async runCompact(
    throughIndex: number | undefined,
    options: KimiCompactionOptions,
  ): Promise<KimiCompactionSlice | undefined> {
    const upToIndex =
      throughIndex ?? this.context.batchCount - 1;
    if (upToIndex < 0) return undefined;
    const { slice, tailBatches } = await this.readActiveWindow(upToIndex);
    if (tailBatches.length === 0) return slice;

    const candidate =
      throughIndex ??
      (options.reason === "manual"
        ? upToIndex
        : this.findSplitIndex(tailBatches, this.maxSize() * this.config.maxRecentSizeRatio));
    if (candidate === undefined) return slice;
    const floor = slice?.to ?? -1;
    const splitIndex = this.avoidOrphanedToolResults(candidate, tailBatches, floor);
    if (splitIndex <= floor) return slice;
    const summarized = tailBatches.filter((batch) => batch.index <= splitIndex);
    if (summarized.length === 0) return slice;

    const allMessages = [
      ...(slice?.messages ?? []),
      ...summarized.flatMap((batch) => batch.messages),
    ];
    const systemMessages = snapshotSystemPrompt([
      ...(slice?.systemMessages ?? []),
      ...summarized.flatMap((batch) =>
        batch.messages.filter(
          (message): message is SystemMessage => message instanceof SystemMessage,
        ),
      ),
    ]);
    const summaryInput = allMessages.filter(
      (message) =>
        message instanceof UserMessage ||
        message instanceof AssistantMessage ||
        message instanceof ToolResultMessage ||
        message instanceof DeveloperMessage,
    );
    this.noteTurn(collectUserMessages(allMessages).length);
    if (options.reason !== "manual") {
      if (this.autoCompactionsInTurn >= this.config.maxCompactionPerTurn) {
        throw new KimiCompactionLimitError(
          `Compaction limit exceeded (${String(this.config.maxCompactionPerTurn)})`,
        );
      }
      this.autoCompactionsInTurn += 1;
    }
    const result = await this.summarize(summaryInput, options);
    if (result === undefined) return slice;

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
    const nextSlice: KimiCompactionSlice = {
      from: 0,
      to: splitIndex,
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
    summarized.at(-1)!.meta.set(KimiCompactionSliceField, nextSlice);
    return nextSlice;
  }

  /** 至少保留最近 maxRecentMessages 条，且最近内容达到 maxRecentSize；切在批次边界。 */
  private findSplitIndex(
    tailBatches: readonly ContextBatch[],
    recentSizeBudget: number,
  ): number | undefined {
    let recentMessages = 0;
    let recentSize = 0;
    let split: number | undefined;
    for (let index = tailBatches.length - 1; index >= 0; index -= 1) {
      const batch = tailBatches[index]!;
      for (const message of batch.messages) {
        if (message instanceof SystemMessage) continue;
        recentMessages += 1;
        recentSize += estimateMessageTokens(message);
      }
      if (index > 0 && !(batch.messages[0] instanceof ToolResultMessage)) {
        split = tailBatches[index - 1]!.index;
      }
      if (recentMessages >= this.config.maxRecentMessages && recentSize >= recentSizeBudget) break;
    }
    return split;
  }

  /** 新的用户输入开启新一轮，重置单轮自动压缩计数。 */
  private noteTurn(userMessageCount: number): void {
    if (userMessageCount === this.lastUserMessageCount) return;
    this.lastUserMessageCount = userMessageCount;
    this.autoCompactionsInTurn = 0;
  }

  /** 切点后不能以工具结果开头，否则结果会失去对应的调用。 */
  private avoidOrphanedToolResults(
    split: number,
    tailBatches: readonly ContextBatch[],
    floor: number,
  ): number {
    let adjusted = split;
    while (adjusted > floor) {
      const next = tailBatches.find((batch) => batch.index === adjusted + 1);
      if (!(next?.messages[0] instanceof ToolResultMessage)) break;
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
    const { provider, model } = this.modelSelection.current;
    const instruction = renderCompactionInstruction(options.customInstructions);
    let input = [...messages];
    let attempts = 0;
    let shrinkAttempts = 0;
    let lastError = "The model did not produce a compaction summary";
    while (attempts < MAX_SUMMARY_ATTEMPTS) {
      attempts += 1;
      options.signal?.throwIfAborted();
      const stream = this.llm.stream({
        provider,
        model,
        signal: options.signal,
        messages: [
          ...input,
          UserMessage.create({ content: [TextBlock.create({ text: instruction })] }),
        ],
      });
      for await (const _chunk of stream) {
        // Provider 的流是惰性的，result() 只有在流被消费完才落定。
      }
      const response: LlmResponse = await stream.result();
      if (response.stopReason === "stop") {
        const summary = extractText(response.message.content).trim();
        if (summary.length > 0) return { summary, usage: response.usage };
        lastError = "The model did not produce a complete compaction summary";
      } else {
        lastError = response.error?.message ?? lastError;
      }
      if (input.length <= 1) break;
      if (isContextOverflowError(lastError) && shrinkAttempts < MAX_OVERFLOW_SHRINK_ATTEMPTS) {
        shrinkAttempts += 1;
        input = this.shrinkAfterOverflow(input, shrinkAttempts);
        continue;
      }
      if (!isContextOverflowError(lastError)) {
        input = dropOldestAndLeadingToolResults(input);
        continue;
      }
      break;
    }
    throw new Error(lastError);
  }

  /** Kimi 的溢出收缩：保留预算内最新的消息，比例依次为 0.7 / 0.5 / 0.35。 */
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
