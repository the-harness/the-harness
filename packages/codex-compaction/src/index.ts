// Copyright 2025 OpenAI. Portions (SUMMARIZATION_PROMPT, SUMMARY_PREFIX, and compaction protocol) adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { BatchMeta, Context, type ContextBatch } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { z } from "zod";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AssistantMessage,
  DeveloperMessage,
  extractText,
  LlmService,
  Message,
  SystemMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type LlmResponse,
  type LlmUsage,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { variant } from "@harness/variants";
import { onScopeDispose } from "reactivity";

export const SUMMARIZATION_PROMPT = `You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.`;

export const SUMMARY_PREFIX =
  "Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:";

const DEFAULT_KEEP_RECENT_USER_TOKENS = 20000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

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

export function formatCodexSummary(summary: string): string {
  return `${SUMMARY_PREFIX}\n${summary}`;
}

@variant("core:codex-compaction:summary")
export class CodexCompactionSummaryMessage extends UserMessage {
  declare readonly from: number;
  declare readonly to: number;
  declare readonly summary?: string;
  declare readonly usage?: LlmUsage;
}

const codexCompactionSliceSchema = z.object({
  from: z.number(),
  to: z.number(),
  systemMessages: z.array(SystemMessage.schema()),
  messages: z.array(Message.schema()),
});

export type CodexCompactionSlice = z.infer<typeof codexCompactionSliceSchema>;

export const CodexCompactionSliceField = BatchMeta.defineField(
  "core:codex-compaction:slice",
  codexCompactionSliceSchema,
);

export interface CodexCompactionRunOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly reason?: "manual" | "threshold" | "overflow";
  readonly throughIndex?: number;
}

export interface CodexCompactionInput extends CodexCompactionRunOptions {
  readonly messages: readonly Message[];
  readonly throughIndex: number;
}

/** Extensible. */
export interface CodexCompactionHooks {
  readonly run: HookSlot<CodexCompactionInput, Promise<CodexCompactionSlice | undefined>>;
  readonly compact: HookSlot<CodexCompactionInput, Promise<readonly Message[]>>;
}

export interface CodexCompactionOptions {
  readonly baseInstructions?: () => string | undefined;
  readonly compactPrompt?: string;
  readonly keepRecentUserTokens?: number;
  readonly maxTokens?: number;
  readonly isContextOverflowError?: (errorMessage: string) => boolean;
}

interface ActiveWindow {
  readonly slice: CodexCompactionSlice | undefined;
  readonly tailBatches: readonly ContextBatch[];
}

function isSummarizable(message: Message): boolean {
  return (
    message instanceof UserMessage ||
    message instanceof AssistantMessage ||
    message instanceof ToolResultMessage ||
    message instanceof DeveloperMessage
  );
}

function rebuildTextOnly(message: UserMessage, text: string): UserMessage {
  return UserMessage.create({
    id: message.id,
    content: [TextBlock.create({ text })],
  });
}

function truncateUserText(text: string, bytes: Uint8Array, maxTokens: number): string {
  const maxBytes = Math.floor(maxTokens) * 4;
  if (bytes.length <= maxBytes) return text;
  const leftBudget = Math.floor(maxBytes / 2);
  const rightBudget = maxBytes - leftBudget;
  let end = leftBudget;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  let start = bytes.length - rightBudget;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  const prefix = textDecoder.decode(bytes.subarray(0, end));
  const suffix = textDecoder.decode(bytes.subarray(start));
  // Codex charges the retained UTF-8 text, with the truncation marker outside that budget.
  const removedTokens = Math.ceil((bytes.length - maxBytes) / 4);
  return `${prefix}…${removedTokens} tokens truncated…${suffix}`;
}

function removeOldestMessage(messages: readonly Message[]): Message[] {
  const [oldest, ...remaining] = messages;
  if (!(oldest instanceof AssistantMessage)) return remaining;
  const callIds = new Set(
    oldest.content.filter((block) => block instanceof ToolCallBlock).map((block) => block.id),
  );
  return remaining.filter(
    (message) => !(message instanceof ToolResultMessage && callIds.has(message.toolCallId)),
  );
}

export class CodexCompactionService {
  readonly hooks: CodexCompactionHooks = {
    run: new HookSlot<CodexCompactionInput, Promise<CodexCompactionSlice | undefined>>(),
    compact: new HookSlot<CodexCompactionInput, Promise<readonly Message[]>>(),
  };

  readonly #context = inject(Context);
  readonly #contextSize = inject(ContextSizeService);
  readonly #llm = inject(LlmService);
  readonly #modelSelection = inject(ModelSelectionService);
  readonly #baseInstructions: (() => string | undefined) | undefined;
  readonly #compactPrompt: string;
  readonly #keepRecentUserTokens: number;
  readonly #isContextOverflowError: (errorMessage: string) => boolean;
  readonly #lifetime = new AbortController();
  #pendingCompaction: Promise<CodexCompactionSlice | undefined> | undefined;

  constructor(options: CodexCompactionOptions = {}) {
    this.#baseInstructions = options.baseInstructions;
    this.#compactPrompt = options.compactPrompt ?? SUMMARIZATION_PROMPT;
    this.#keepRecentUserTokens = options.keepRecentUserTokens ?? DEFAULT_KEEP_RECENT_USER_TOKENS;
    this.#isContextOverflowError = options.isContextOverflowError ?? defaultIsContextOverflowError;
    onScopeDispose(() => this.#lifetime.abort());
  }

  async readActiveWindow(upToIndex: number = this.#context.batchCount - 1): Promise<ActiveWindow> {
    if (upToIndex < 0) return { slice: undefined, tailBatches: [] };
    const tailBatches: ContextBatch[] = [];
    let slice: CodexCompactionSlice | undefined;
    for await (const batch of this.#context.readBackward()) {
      if (batch.index > upToIndex) continue;
      const found = batch.meta.get(CodexCompactionSliceField);
      if (found !== undefined) {
        slice = found;
        break;
      }
      tailBatches.push(batch);
    }
    tailBatches.reverse();
    return { slice, tailBatches };
  }

  async latestSlice(upToIndex?: number): Promise<CodexCompactionSlice | undefined> {
    return (await this.readActiveWindow(upToIndex)).slice;
  }

  async estimateActiveSize(upToIndex: number = this.#context.batchCount - 1): Promise<number> {
    const { slice, tailBatches } = await this.readActiveWindow(upToIndex);
    const messages: Message[] = [
      ...(slice?.systemMessages ?? []),
      ...(slice?.messages ?? []),
      ...tailBatches.flatMap((batch) => batch.messages),
    ];
    return messages.reduce((total, message) => total + this.#contextSize.sizeOf(message), 0);
  }

  async compact(
    options: CodexCompactionRunOptions = {},
  ): Promise<CodexCompactionSlice | undefined> {
    if (this.#pendingCompaction) return this.#pendingCompaction;
    const throughIndex = options.throughIndex ?? this.#context.batchCount - 1;
    if (throughIndex < 0) return undefined;

    const promise = (async () => {
      const { slice, tailBatches } = await this.readActiveWindow(throughIndex);
      if (tailBatches.length === 0) return slice;

      const systemMessages: SystemMessage[] = [...(slice?.systemMessages ?? [])];
      const activeMessages: Message[] = [...(slice?.messages ?? [])];
      for (const batch of tailBatches) {
        for (const message of batch.messages) {
          if (message instanceof SystemMessage) {
            systemMessages.push(message);
          } else {
            activeMessages.push(message);
          }
        }
      }

      const input: CodexCompactionInput = {
        ...options,
        messages: activeMessages,
        throughIndex,
      };

      const nextSlice = await this.hooks.run.run(input, async (hookInput) => {
        const compactedMessages = await this.summarize(hookInput);
        return {
          from: slice ? slice.to + 1 : 0,
          to: throughIndex,
          systemMessages,
          messages: compactedMessages,
        };
      });

      if (nextSlice !== undefined) {
        tailBatches[tailBatches.length - 1]!.meta.set(CodexCompactionSliceField, nextSlice);
      }
      return nextSlice;
    })();

    this.#pendingCompaction = promise;
    try {
      return await promise;
    } finally {
      if (this.#pendingCompaction === promise) {
        this.#pendingCompaction = undefined;
      }
    }
  }

  protected async defaultSummarize(
    messages: readonly Message[],
    options?: CodexCompactionRunOptions & { readonly throughIndex: number },
  ): Promise<Message> {
    const { provider, model } = this.#modelSelection.current;
    const lifetime = this.#lifetime.signal;
    const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
    const systemPrompt = this.#baseInstructions?.();
    let input = [
      ...messages,
      UserMessage.create({ content: [TextBlock.create({ text: this.#compactPrompt })] }),
    ];
    let response: LlmResponse;
    for (;;) {
      signal.throwIfAborted();
      try {
        const stream = this.#llm.stream({ provider, model, signal, systemPrompt, messages: input });
        for await (const _chunk of stream) {
          // The provider produces chunks lazily, and result() only settles once the stream runs.
        }
        response = await stream.result();
        signal.throwIfAborted();
        if (response.stopReason === "error") {
          throw new Error(
            response.error?.message ?? "The model did not produce a compaction summary",
          );
        }
        break;
      } catch (error) {
        signal.throwIfAborted();
        const message =
          error instanceof Error ? error.message : typeof error === "string" ? error : "";
        if (input.length <= 1 || !this.#isContextOverflowError(message)) throw error;
        input = removeOldestMessage(input);
      }
    }
    const summary = extractText(response.message.content).trim();
    if (response.stopReason !== "stop" || summary.length === 0) {
      throw new Error(
        response.error?.message ?? "The model did not produce a complete compaction summary",
      );
    }
    return CodexCompactionSummaryMessage.create({
      from: 0,
      to: options?.throughIndex ?? 0,
      summary,
      usage: response.usage,
      content: [TextBlock.create({ text: formatCodexSummary(summary) })],
    });
  }

  protected summarize(input: CodexCompactionInput): Promise<readonly Message[]> {
    return this.hooks.compact.run(input, async (hookInput) => {
      const messages = hookInput.messages.filter(isSummarizable);
      const summary = await this.defaultSummarize(messages, hookInput);
      return [...this.#retainedUserMessages(messages), summary];
    });
  }

  #retainedUserMessages(messages: readonly Message[]): UserMessage[] {
    const retained: UserMessage[] = [];
    let remaining = this.#keepRecentUserTokens;
    for (let index = messages.length - 1; index >= 0 && remaining > 0; index--) {
      const message = messages[index]!;
      if (!(message instanceof UserMessage)) continue;
      if (message.meta.get(SupplementaryField) === true) continue;
      const text = extractText(message.content);
      if (text.startsWith(`${SUMMARY_PREFIX}\n`)) continue;
      const bytes = textEncoder.encode(text);
      retained.push(rebuildTextOnly(message, truncateUserText(text, bytes, remaining)));
      remaining = Math.max(remaining - Math.ceil(bytes.length / 4), 0);
    }
    return retained.reverse();
  }
}

export function useCodexCompaction(options: CodexCompactionOptions = {}): void {
  const loop = inject(AgentLoop);
  const context = inject(Context);
  const compaction = inject(CodexCompactionService);
  const isOverflow = options.isContextOverflowError ?? defaultIsContextOverflowError;

  loop.hooks.readBatch.use(({ batch, messages }, next) => {
    const slice = batch.meta.get(CodexCompactionSliceField);
    if (slice !== undefined) {
      messages.unshift(...slice.systemMessages, ...slice.messages);
      return false;
    }
    return next();
  });

  loop.hooks.transformContext.use(async (_input, next) => {
    const lastIndex = context.batchCount - 1;
    if (lastIndex >= 0 && options.maxTokens !== undefined) {
      const activeSize = await compaction.estimateActiveSize(lastIndex);
      if (activeSize >= options.maxTokens) {
        await compaction.compact({ reason: "threshold", throughIndex: lastIndex });
      }
    }
    return next();
  });

  loop.hooks.handleError.use(async (error, next) => {
    const message = error instanceof Error ? error.message : String(error);
    if (isOverflow(message) && context.batchCount > 0) {
      const throughIndex = context.batchCount - 1;
      const compacted = await compaction.compact({ reason: "overflow", throughIndex });
      // Returning without next() makes the agent loop retry; only a compaction that covers the history can help.
      if (compacted !== undefined && compacted.to >= throughIndex) return;
    }
    return next(error);
  });
}
