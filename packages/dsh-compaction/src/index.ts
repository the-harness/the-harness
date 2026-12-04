import { AgentLoop } from "@harness/agent-loop";
import { BatchMeta, Context, type ContextBatch } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { inject, optionalInject } from "@harness/di";
import { z } from "zod";
import {
  AssistantMessage,
  LlmService,
  Message,
  SystemMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type ContentBlock,
  type LlmRequest,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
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

const CONTEXT_OVERFLOW_PATTERNS = [
  /context[_\s-]?length/i,
  /context[_\s-]?window/i,
  /maximum context/i,
  /prompt is too long/i,
  /too many tokens/i,
  /token limit/i,
  /context_window_exceeded/i,
];

export function isDshContextOverflowError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return CONTEXT_OVERFLOW_PATTERNS.some((p) => p.test(message));
}

export function frameSummary(summaryText: string): ContentBlock[] {
  return [
    TextBlock.create({ text: `${CHECKPOINT_PREAMBLE}\n\n<compacted-summary>` }),
    TextBlock.create({ text: summaryText.trim() }),
    TextBlock.create({ text: "</compacted-summary>" }),
  ];
}

@variant("core:dsh-compaction:summary")
export class DshCompactionSummaryMessage extends UserMessage {
  declare readonly from: number;
  declare readonly to: number;
}

const dshCompactionSliceSchema = z.object({
  from: z.number(),
  to: z.number(),
  messages: z.array(Message.schema()),
});

export type DshCompactionSlice = z.infer<typeof dshCompactionSliceSchema>;

export const DshCompactionSliceField = BatchMeta.defineField(
  "core:dsh-compaction:slice",
  dshCompactionSliceSchema,
);

export interface DshCompactionRunOptions {
  readonly throughIndex?: number;
  readonly retainRatio?: number;
  readonly thresholdTokens?: number;
  readonly systemPrompt?: string;
  readonly tools?: LlmRequest["tools"];
}

export interface DshCompactionOptions {
  readonly maxTokens?: () => number | undefined;
  readonly systemPrompt?: () => string | undefined;
}

export class DshCompactionService {
  private readonly context = inject(Context);
  private readonly contextSize = inject(ContextSizeService);
  private readonly llm = inject(LlmService);
  private readonly modelSelection = inject(ModelSelectionService);
  private readonly toolCall = optionalInject(ToolCallService);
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

  async readActiveWindow(
    upToIndex: number = this.context.batchCount - 1,
  ): Promise<{ readonly slice: DshCompactionSlice | undefined; readonly tailBatches: readonly ContextBatch[] }> {
    if (upToIndex < 0) return { slice: undefined, tailBatches: [] };
    const tailBatches: ContextBatch[] = [];
    let slice: DshCompactionSlice | undefined;
    for await (const batch of this.context.readBackward()) {
      if (batch.index > upToIndex) continue;
      const found = batch.meta.get(DshCompactionSliceField);
      if (found !== undefined) {
        slice = found;
        break;
      }
      tailBatches.push(batch);
    }
    tailBatches.reverse();
    return { slice, tailBatches };
  }

  async estimateActiveSize(upToIndex: number = this.context.batchCount - 1): Promise<number> {
    const { slice, tailBatches } = await this.readActiveWindow(upToIndex);
    const messages: Message[] = [
      ...(slice?.messages ?? []),
      ...tailBatches.flatMap((b) => b.messages),
    ];
    return messages.reduce((total, m) => total + this.contextSize.sizeOf(m), 0);
  }

  async compact(options: DshCompactionRunOptions = {}): Promise<DshCompactionSlice | undefined> {
    if (this.pendingCompaction) return this.pendingCompaction;
    const throughIndex = options.throughIndex ?? this.context.batchCount - 1;
    if (throughIndex < 0) return undefined;

    const promise = (async () => {
      const { slice, tailBatches } = await this.readActiveWindow(throughIndex);
      if (tailBatches.length === 0) return slice;

      const activeMessages: Message[] = [
        ...(slice?.messages ?? []),
        ...tailBatches.flatMap((b) => b.messages),
      ].filter((m) => !(m instanceof SystemMessage));

      if (activeMessages.length === 0) return slice;

      // Phase 1: Model-free tool-result pruning
      const pruned = pruneToolResults(activeMessages);
      if (options.thresholdTokens !== undefined) {
        const prunedTokens = pruned.reduce((t, m) => t + this.contextSize.sizeOf(m), 0);
        if (prunedTokens < options.thresholdTokens) {
          const nextSlice: DshCompactionSlice = {
            from: slice ? slice.to + 1 : 0,
            to: throughIndex,
            messages: pruned,
          };
          tailBatches[tailBatches.length - 1]!.meta.set(DshCompactionSliceField, nextSlice);
          return nextSlice;
        }
      }

      // Phase 2: LLM summarization with retained tail
      const retainRatio = options.retainRatio ?? DEFAULT_RETAIN_RATIO;
      const splitIndex = selectSplitIndex(pruned, retainRatio, (m) => this.contextSize.sizeOf(m));
      const compactPrefix = pruned.slice(0, splitIndex);
      const retainedTail = pruned.slice(splitIndex);

      if (compactPrefix.length === 0) {
        const nextSlice: DshCompactionSlice = {
          from: slice ? slice.to + 1 : 0,
          to: throughIndex,
          messages: pruned,
        };
        tailBatches[tailBatches.length - 1]!.meta.set(DshCompactionSliceField, nextSlice);
        return nextSlice;
      }

      const selection = this.modelSelection.current;
      const requestMessages: Message[] = [
        ...compactPrefix,
        UserMessage.create({ content: [TextBlock.create({ text: COMPACTION_INSTRUCTION })] }),
      ];

      let summaryText = "";
      for await (const chunk of this.llm.stream({
        provider: selection.provider,
        model: selection.model,
        systemPrompt: options.systemPrompt,
        tools: options.tools ?? this.toolCall?.tools.map((t) => t.declaration()),
        messages: requestMessages,
        signal: this.lifetime.signal,
      })) {
        if (chunk.type === "text_delta") {
          summaryText += chunk.delta;
        }
      }

      const summaryMsg = DshCompactionSummaryMessage.create({
        from: slice ? slice.to + 1 : 0,
        to: throughIndex,
        content: frameSummary(summaryText || "(empty summary)"),
      });

      const nextSlice: DshCompactionSlice = {
        from: slice ? slice.to + 1 : 0,
        to: throughIndex,
        messages: [summaryMsg, ...retainedTail],
      };
      tailBatches[tailBatches.length - 1]!.meta.set(DshCompactionSliceField, nextSlice);
      this.systemRebuildFlag = true;
      return nextSlice;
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

export function pruneToolResults(messages: readonly Message[]): Message[] {
  return messages.map((msg) => {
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

  // Walk backwards keeping complete tool-call / tool-result groups together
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
    // Keep at least nothing if retainBudget is 0, otherwise compact everything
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
  llm: LlmService = inject(LlmService),
): number | undefined {
  const selection = modelSelection.current;
  const model = llm.models.find(
    (m) => m.provider === selection.provider && m.id === selection.model,
  );
  if (!model) return undefined;
  const byRatio = Math.floor((model.contextWindow - 8192) * DEFAULT_THRESHOLD_RATIO);
  const byHeadroom = model.contextWindow - DEFAULT_HEADROOM_TOKENS;
  return Math.max(16384, Math.min(byRatio, byHeadroom));
}

export function useDshCompaction(options: DshCompactionOptions = {}): void {
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const compaction = inject(DshCompactionService);
  const modelSelection = inject(ModelSelectionService);
  const llm = inject(LlmService);
  const slashRegistry = optionalInject(SlashCommandRegistry);

  if (slashRegistry) {
    const command = Object.assign(new BuiltinSlashCommand(), {
      name: "compact",
      description: "Compact conversation history into a summary checkpoint",
      execute() {
        const threshold =
          options.maxTokens?.() ?? resolveDshCompactionThreshold(modelSelection, llm);
        void compaction.compact({
          thresholdTokens: threshold,
          systemPrompt: options.systemPrompt?.(),
        });
        return undefined;
      },
    });
    slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
  }

  loop.hooks.readBatch.use(({ batch, messages }, next) => {
    const slice = batch.meta.get(DshCompactionSliceField);
    if (slice !== undefined) {
      messages.unshift(...slice.messages);
      return false;
    }
    return next();
  });

  loop.hooks.transformContext.use(async (_input, next) => {
    const threshold =
      options.maxTokens?.() ?? resolveDshCompactionThreshold(modelSelection, llm);
    if (threshold !== undefined && context.batchCount > 0) {
      const size = await compaction.estimateActiveSize();
      if (size >= threshold) {
        await compaction.compact({
          thresholdTokens: threshold,
          systemPrompt: options.systemPrompt?.(),
        });
      }
    }

    return next();
  });

  let overflowRetries = 0;
  loop.hooks.handleError.use(async (error, next) => {
    if (isDshContextOverflowError(error) && overflowRetries < 2) {
      overflowRetries += 1;
      await compaction.compact({
        retainRatio: 0,
        systemPrompt: options.systemPrompt?.(),
      });
      return;
    }
    overflowRetries = 0;
    return next(error);
  });
}
