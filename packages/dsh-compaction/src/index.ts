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
import { Context } from "@harness/context";
import { ContextSizeService, MeasuredContextField } from "@harness/context-size";
import { inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { z } from "zod";
import {
  AssistantMessage,
  Message,
  MessageMeta,
  SystemMessage,
  TextBlock,
  TextDeltaChunk,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type ContentBlock,
  type ToolDeclaration,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { ToolCallService } from "@harness/tool-call";
import { ModelContextWindowField, ModelService } from "@harness/model";
import { variant } from "@harness/variants";
import { onScopeDispose } from "reactivity";

export const PRUNE_MARKER = "\n\n[... tool result middle pruned ...]\n\n";
export const PRUNE_THRESHOLD_CHARS = 8192;
export const PRUNE_HEAD_CHARS = 4096;
export const PRUNE_TAIL_CHARS = 1024;
export const DEFAULT_RETAIN_RATIO = 0.16;
export const DEFAULT_THRESHOLD_RATIO = 0.8;
export const DEFAULT_HEADROOM_TOKENS = 65536;

export const CHECKPOINT_PREAMBLE =
  "This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.";

export const COMPACTION_INSTRUCTION = `You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.

Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.

## Primary Request and Intent
- [the user's original and evolving goals; quote verbatim where the exact wording matters]

## Key Technical Concepts
- [technologies, frameworks, patterns, and conventions in play]

## Files and Code
- [exact path: why it matters, key changes or snippets]

## Errors and Fixes
- [error: how it was resolved, plus any related user feedback]

## Pending Jobs
- [explicitly requested work not yet completed]

## Current Work
- [precisely what was in progress at this checkpoint]

## Next Step
- [the single next action, directly in line with the most recent request, or "(none)"]

## Critical Context
- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]

Rules:
- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.
- Capture user feedback and explicit instructions faithfully, especially corrections.
- Do NOT mention this summarization request or that the context was compacted.
- Output only the checkpoint text: do not call any tool or take any other action.
- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.`;

export function frameSummary(summaryText: string): ContentBlock[] {
  return [
    TextBlock.create({ text: `${CHECKPOINT_PREAMBLE}\n\n<compacted-summary>` }),
    TextBlock.create({ text: summaryText.trim() }),
    TextBlock.create({ text: "</compacted-summary>" }),
  ];
}

@variant("core:dsh-compaction:summary")
export class DshCompactionSummaryMessage extends UserMessage.withFields({
  from: z.number(),
  to: z.number(),
}) {}

const dshCompactionSliceSchema = z.object({
  from: z.number(),
  to: z.number(),
  messages: z.array(Message.schema()),
});

export type DshCompactionSlice = z.infer<typeof dshCompactionSliceSchema>;

export interface DshCompactionRunOptions {
  readonly reason?: CompactionReason;
  readonly throughIndex?: number;
  readonly retainRatio?: number;
  readonly thresholdTokens?: number;
  readonly systemPrompt?: string;
  readonly tools?: readonly ToolDeclaration[];
  readonly signal?: AbortSignal;
}

// Extensible: hooks are effect-scoped.
export interface DshCompactionHooks {
  readonly systemPrompt: HookSlot<void, string | undefined>; // system prompt counted in size estimates and sent with the summary request
}

export class DshCompactionService {
  readonly hooks: DshCompactionHooks = {
    systemPrompt: new HookSlot(),
  };
  private readonly context = inject(Context);
  private readonly contextSize = inject(ContextSizeService);
  private readonly modelSelection = inject(ModelSelectionService);
  readonly slices = new CompactionSliceTable("dsh", dshCompactionSliceSchema);
  private readonly toolCall = optionalInject(ToolCallService);
  private readonly notice = optionalInject(CompactionNoticeService);
  private readonly lifetime = new AbortController();
  private pendingCompaction: Promise<DshCompactionSlice | undefined> | undefined;
  private systemRebuildFlag = false;

  constructor() {
    onScopeDispose(() => this.lifetime.abort());
  }

  get needsSystemRebuild(): boolean {
    return this.systemRebuildFlag;
  }

  consumeSystemRebuild(): boolean {
    const val = this.systemRebuildFlag;
    this.systemRebuildFlag = false;
    return val;
  }

  readActiveWindow(upToIndex?: number): Promise<SliceWindow<DshCompactionSlice>> {
    return readSliceWindow(this.context, this.slices, upToIndex);
  }

  // The committed window the model sees: the latest slice followed by the newer entries.
  async activeMessages(upToIndex?: number): Promise<Message[]> {
    const { slice, tailEntries } = await this.readActiveWindow(upToIndex);
    return [...(slice?.messages ?? []), ...tailEntries.map((entry) => entry.message)];
  }

  systemPrompt(): string | undefined {
    return this.hooks.systemPrompt.run(undefined, () => undefined);
  }

  async estimateActiveSize(
    upToIndex: number = this.context.length - 1,
    options?: { readonly systemPrompt?: string; readonly tools?: LlmRequest["tools"] },
  ): Promise<number> {
    const systemPrompt = options?.systemPrompt ?? this.systemPrompt();
    const messages = await this.activeMessages(upToIndex);
    if (upToIndex >= this.context.length - 1) messages.push(...this.context.pending);
    if (systemPrompt && !messages.some((m) => m instanceof SystemMessage)) {
      messages.unshift(SystemMessage.create({ content: [TextBlock.create({ text: systemPrompt })] }));
    }
    return this.contextSize.contextSize(messages);
  }

  async compact(runOptions: DshCompactionRunOptions = {}): Promise<DshCompactionSlice | undefined> {
    const options = { ...runOptions, systemPrompt: runOptions.systemPrompt ?? this.systemPrompt() };
    options.signal?.throwIfAborted();
    if (this.pendingCompaction) {
      const signal = options.signal;
      if (!signal) return this.pendingCompaction;
      let onAbort: (() => void) | undefined;
      try {
        return await Promise.race([
          this.pendingCompaction,
          new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
            signal.addEventListener("abort", onAbort, { once: true });
          }),
        ]);
      } finally {
        if (onAbort) signal.removeEventListener("abort", onAbort);
      }
    }
    const throughIndex = options.throughIndex ?? this.context.length - 1;
    if (throughIndex < 0) return undefined;

    const promise = (async () => {
      const { slice, tailEntries } = await this.readActiveWindow(throughIndex);
      const effectiveTail = tailEntries.filter(
        (entry) =>
          !(entry.message instanceof CompactionNoticeMessage) &&
          !(entry.message instanceof NoticeMessage),
      );
      if (effectiveTail.length === 0) return slice;

      const anchorEntry = effectiveTail[effectiveTail.length - 1]!;
      const activeMessages: Message[] = [
        ...(slice?.messages ?? []),
        ...effectiveTail.map((e) => e.message),
      ].filter(
        (m) =>
          !(m instanceof SystemMessage) &&
          !(m instanceof CompactionNoticeMessage) &&
          !(m instanceof NoticeMessage),
      );

      if (activeMessages.length === 0) return slice;

      const pruned = pruneToolResults(activeMessages);
      if (options.thresholdTokens !== undefined) {
        const prunedForEstimate =
          options.systemPrompt && !pruned.some((m) => m instanceof SystemMessage)
            ? [
                SystemMessage.create({
                  content: [TextBlock.create({ text: options.systemPrompt })],
                }),
                ...pruned,
              ]
            : pruned;
        const prunedTokens = this.contextSize.contextSize(prunedForEstimate);
        if (prunedTokens < options.thresholdTokens) {
          const nextSlice: DshCompactionSlice = {
            from: slice ? slice.to + 1 : 0,
            to: anchorEntry.index,
            messages: pruned,
          };
          this.slices.set(anchorEntry.message.id, nextSlice);
          return nextSlice;
        }
      }

      const retainRatio = options.retainRatio ?? DEFAULT_RETAIN_RATIO;
      const splitIndex = selectSplitIndex(pruned, retainRatio, (m) => this.contextSize.sizeOf(m));
      const compactPrefix = pruned.slice(0, splitIndex);
      const retainedTail = pruned.slice(splitIndex);

      if (compactPrefix.length === 0) {
        const nextSlice: DshCompactionSlice = {
          from: slice ? slice.to + 1 : 0,
          to: anchorEntry.index,
          messages: pruned,
        };
        this.slices.set(anchorEntry.message.id, nextSlice);
        return nextSlice;
      }

      const tokensBefore = this.notice
        ? await this.estimateActiveSize(undefined, {
            systemPrompt: options.systemPrompt,
            tools: options.tools,
          })
        : undefined;
      return runWithCompactionNotice(this.notice, options.reason, async () => {
        const current = this.modelSelection.current;
        const modelScope = this.modelSelection.modelScope;
        if (current === null || modelScope === undefined) {
          throw new Error(current === null ? "no model selected" : `unknown model '${current}'`);
        }
        const model = modelScope.get(ModelService);
        const requestMessages: Message[] = [
          ...(options.systemPrompt
            ? [SystemMessage.create({ content: [TextBlock.create({ text: options.systemPrompt })] })]
            : []),
          ...compactPrefix,
          UserMessage.create({ content: [TextBlock.create({ text: COMPACTION_INSTRUCTION })] }),
        ];

        const signal = options.signal
          ? AbortSignal.any([this.lifetime.signal, options.signal])
          : this.lifetime.signal;
        let summaryText = "";
        for await (const chunk of model.stream({
          sessionId: this.context.id,
          usageSource: CompactionUsageSource.create({ strategy: "dsh" }),
          tools: options.tools ?? this.toolCall?.tools.map((t) => t.declaration()),
          messages: requestMessages,
          signal,
        })) {
          signal.throwIfAborted();
          if (chunk instanceof TextDeltaChunk) {
            summaryText += chunk.delta;
          }
        }
        signal.throwIfAborted();

        const trimmedSummary = summaryText.trim();
        const summaryMsg = DshCompactionSummaryMessage.create({
          from: slice ? slice.to + 1 : 0,
          to: anchorEntry.index,
          content: frameSummary(trimmedSummary || "(empty summary)"),
        });

        const nextSlice: DshCompactionSlice = {
          from: slice ? slice.to + 1 : 0,
          to: anchorEntry.index,
          messages: [summaryMsg, ...retainedTail],
        };
        this.slices.set(anchorEntry.message.id, nextSlice);
        this.systemRebuildFlag = true;
        if (!this.notice) return { value: nextSlice };
        const postWindow = await this.readActiveWindow(this.context.length - 1);
        const activePost: Message[] = [
          ...(options.systemPrompt
            ? [
                SystemMessage.create({
                  content: [TextBlock.create({ text: options.systemPrompt })],
                }),
              ]
            : []),
          ...(postWindow.slice?.messages ?? []),
          ...postWindow.tailEntries
            .map((entry) => entry.message)
            .filter(
              (msg) => !(msg instanceof CompactionNoticeMessage) && !(msg instanceof NoticeMessage),
            ),
          ...this.context.pending,
        ];
        return {
          value: nextSlice,
          notice: { summary: trimmedSummary, tokensBefore, activeMessages: activePost },
        };
      });
    })();

    this.pendingCompaction = promise;
    try {
      return await promise;
    } finally {
      if (this.pendingCompaction === promise) {
        this.pendingCompaction = undefined;
      }
    }
  }
}

function stripMeasuredContext(msg: Message): Message {
  if (!(msg instanceof AssistantMessage) || !msg.meta.has(MeasuredContextField)) {
    return msg;
  }
  const meta = new MessageMeta(msg.meta);
  meta.delete(MeasuredContextField);
  return AssistantMessage.create({
    id: msg.id,
    provider: msg.provider,
    model: msg.model,
    content: msg.content,
    meta,
  });
}

export function pruneToolResults(messages: readonly Message[]): Message[] {
  return messages.map((msg) => {
    if (msg instanceof AssistantMessage) return stripMeasuredContext(msg);
    if (!(msg instanceof ToolResultMessage)) return msg;
    const textLength = msg.content.reduce(
      (sum, b) => (b instanceof TextBlock ? sum + b.text.length : sum),
      0,
    );
    if (textLength <= PRUNE_THRESHOLD_CHARS) return msg;

    const fullText = msg.content
      .filter((b): b is TextBlock => b instanceof TextBlock)
      .map((b) => b.text)
      .join("");
    const nonText = msg.content.filter((b) => !(b instanceof TextBlock));
    const head = fullText.slice(0, PRUNE_HEAD_CHARS);
    const tail = fullText.slice(fullText.length - PRUNE_TAIL_CHARS);
    return ToolResultMessage.create({
      id: msg.id,
      toolCallId: msg.toolCallId,
      toolName: msg.toolName,
      isError: msg.isError,
      content: [TextBlock.create({ text: `${head}${PRUNE_MARKER}${tail}` }), ...nonText],
    });
  });
}

function selectSplitIndex(
  messages: readonly Message[],
  retainRatio: number,
  sizeOf: (m: Message) => number,
): number {
  if (retainRatio <= 0 || messages.length === 0) return messages.length;
  const total = messages.reduce((sum, m) => sum + sizeOf(m), 0);
  const retainBudget = Math.floor(total * retainRatio);
  let retained = 0;
  let split = messages.length;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!;
    const cost = sizeOf(msg);
    if (retained + cost > retainBudget && split < messages.length) break;
    retained += cost;
    split = i;
  }

  // Ensure we don't split between an AssistantMessage with tool calls and its ToolResultMessages
  while (split > 0 && messages[split] instanceof ToolResultMessage) {
    split -= 1;
  }
  if (split === messages.length && messages.length > 0) {
    return messages.length;
  }
  // Never leave trailing AssistantMessage with open tool calls in compactPrefix without its results
  if (split > 0 && messages[split - 1] instanceof AssistantMessage) {
    const prev = messages[split - 1] as AssistantMessage;
    const hasToolCalls = prev.content.some((b) => b instanceof ToolCallBlock);
    if (hasToolCalls && messages[split] instanceof ToolResultMessage) {
      split -= 1;
    }
  }
  return split;
}

export function resolveDshCompactionThreshold(
  modelSelection: ModelSelectionService = inject(ModelSelectionService),
): number | undefined {
  const model = modelSelection.model;
  if (!model) return undefined;
  const contextWindow = model.get(ModelContextWindowField) ?? 0;
  const byRatio = Math.floor((contextWindow - 8192) * DEFAULT_THRESHOLD_RATIO);
  const byHeadroom = contextWindow - DEFAULT_HEADROOM_TOKENS;
  return Math.max(16384, Math.min(byRatio, byHeadroom));
}

export class DshModelInput extends ModelInput {
  private readonly compaction = inject(DshCompactionService);
  private readonly modelSelection = inject(ModelSelectionService);

  protected override async load(signal: AbortSignal): Promise<Message[]> {
    const threshold = resolveDshCompactionThreshold(this.modelSelection);
    if (threshold !== undefined && this.context.length > 0) {
      const size = await this.compaction.estimateActiveSize();
      signal.throwIfAborted();
      if (size >= threshold) {
        await this.compaction.compact({ reason: "threshold", thresholdTokens: threshold, signal });
      }
    }
    return this.compaction.activeMessages();
  }
}
