// Copyright 2025 OpenAI. Portions (SUMMARIZATION_PROMPT, SUMMARY_PREFIX, and compaction protocol) adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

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
  ContextOverflowErrorInfo,
  DeveloperMessage,
  extractText,
  LlmError,
  LlmErrorInfo,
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
import { ModelService } from "@harness/model";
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
export class CodexCompactionSummaryMessage extends UserMessage.withFields({
  from: z.number(),
  to: z.number(),
  summary: z.string().optional(),
  usage: z.custom<LlmUsage>((v) => typeof v === "object" && v !== null).optional(),
}) {}

const codexCompactionSliceSchema = z.object({
  from: z.number(),
  to: z.number(),
  systemMessages: z.array(SystemMessage.schema()),
  messages: z.array(Message.schema()),
});

export type CodexCompactionSlice = z.infer<typeof codexCompactionSliceSchema>;

export interface CodexCompactionRunOptions {
  readonly signal?: AbortSignal;
  readonly customInstructions?: string;
  readonly reason?: CompactionReason;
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
}

interface ActiveWindow {
  readonly slice: CodexCompactionSlice | undefined;
  readonly tailEntries: readonly ContextEntry[];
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
    run: new HookSlot(),
    compact: new HookSlot(),
  };

  private readonly context = inject(Context);
  private readonly contextSize = inject(ContextSizeService);
  private readonly modelSelection = inject(ModelSelectionService);
  private readonly notice = optionalInject(CompactionNoticeService);
  readonly slices = new CompactionSliceTable("codex", codexCompactionSliceSchema);
  private readonly baseInstructions: (() => string | undefined) | undefined;
  private readonly compactPrompt: string;
  private readonly keepRecentUserTokens: number;
  private readonly lifetime = new AbortController();
  private pendingCompaction: Promise<CodexCompactionSlice | undefined> | undefined;

  constructor(options: CodexCompactionOptions = {}) {
    this.baseInstructions = options.baseInstructions;
    this.compactPrompt = options.compactPrompt ?? SUMMARIZATION_PROMPT;
    this.keepRecentUserTokens = options.keepRecentUserTokens ?? DEFAULT_KEEP_RECENT_USER_TOKENS;
    onScopeDispose(() => this.lifetime.abort());
  }

  async readActiveWindow(upToIndex: number = this.context.length - 1): Promise<ActiveWindow> {
    if (upToIndex < 0) return { slice: undefined, tailEntries: [] };
    const tailEntries: ContextEntry[] = [];
    let slice: CodexCompactionSlice | undefined;
    for await (const entry of this.context.readBackward()) {
      if (entry.index > upToIndex) continue;
      const found = await this.slices.get(entry.message.id);
      if (found !== undefined) {
        slice = found;
        break;
      }
      tailEntries.push(entry);
    }
    tailEntries.reverse();
    return { slice, tailEntries };
  }

  async latestSlice(upToIndex?: number): Promise<CodexCompactionSlice | undefined> {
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
    const systemPrompt = this.baseInstructions?.();
    if (systemPrompt && !messages.some((m) => m instanceof SystemMessage)) {
      messages.unshift(
        SystemMessage.create({ content: [TextBlock.create({ text: systemPrompt })] }),
      );
    }
    return this.contextSize.contextSize(messages);
  }

  async compact(
    options: CodexCompactionRunOptions = {},
  ): Promise<CodexCompactionSlice | undefined> {
    if (this.pendingCompaction) return this.pendingCompaction;
    const throughIndex = options.throughIndex ?? this.context.length - 1;
    if (throughIndex < 0) return undefined;

    const promise = (async () => {
      const { slice, tailEntries } = await this.readActiveWindow(throughIndex);
      const effectiveTail = tailEntries.filter(
        (entry) => !(entry.message instanceof CompactionNoticeMessage),
      );
      if (effectiveTail.length === 0) return slice;

      const systemMessages: SystemMessage[] = [...(slice?.systemMessages ?? [])];
      const activeMessages: Message[] = [...(slice?.messages ?? [])];
      for (const { message } of effectiveTail) {
        if (message instanceof SystemMessage) {
          systemMessages.push(message);
        } else {
          activeMessages.push(message);
        }
      }

      const anchorEntry = effectiveTail[effectiveTail.length - 1]!;
      const input: CodexCompactionInput = {
        ...options,
        messages: activeMessages,
        throughIndex: anchorEntry.index,
      };

      const tokensBefore = this.notice ? await this.estimateActiveSize() : undefined;
      return runWithCompactionNotice(this.notice, options.reason, async () => {
        const nextSlice = await this.hooks.run.run(input, async (hookInput) => {
          const compactedMessages = await this.summarize(hookInput);
          return {
            from: slice ? slice.to + 1 : 0,
            to: anchorEntry.index,
            systemMessages,
            messages: compactedMessages,
          };
        });

        if (nextSlice === undefined) return { value: undefined };
        this.slices.set(anchorEntry.message.id, nextSlice);
        if (!this.notice) return { value: nextSlice };

        const postWindow = await this.readActiveWindow(this.context.length - 1);
        const activePost: Message[] = [
          ...(postWindow.slice?.systemMessages ?? []),
          ...(postWindow.slice?.messages ?? []),
          ...postWindow.tailEntries
            .map((entry) => entry.message)
            .filter((msg) => !(msg instanceof CompactionNoticeMessage)),
          ...this.context.pending,
        ];
        const sys = this.baseInstructions?.();
        if (sys && !activePost.some((msg) => msg instanceof SystemMessage)) {
          activePost.unshift(
            SystemMessage.create({ content: [TextBlock.create({ text: sys })] }),
          );
        }
        const summaryMsg = nextSlice.messages.find(
          (msg): msg is CodexCompactionSummaryMessage => msg instanceof CodexCompactionSummaryMessage,
        );
        const fallbackContent = nextSlice.messages.find(
          (msg): msg is ContentMessage => msg instanceof ContentMessage,
        );
        const summary =
          summaryMsg?.summary ??
          (fallbackContent ? extractText(fallbackContent.content).replace(SUMMARY_PREFIX, "").trim() : undefined);
        return {
          value: nextSlice,
          notice: { summary, tokensBefore, activeMessages: activePost },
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

  protected async defaultSummarize(
    messages: readonly Message[],
    options?: CodexCompactionRunOptions & { readonly throughIndex: number },
  ): Promise<Message> {
    const current = this.modelSelection.current;
    const modelScope = this.modelSelection.modelScope;
    if (current === null || modelScope === undefined) {
      throw new Error(current === null ? "no model selected" : `unknown model '${current}'`);
    }
    const model = modelScope.get(ModelService);
    const lifetime = this.lifetime.signal;
    const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
    const systemPrompt = this.baseInstructions?.();
    let input: Message[] = [
      ...messages,
      UserMessage.create({ content: [TextBlock.create({ text: this.compactPrompt })] }),
    ];
    let response: LlmResponse;
    for (;;) {
      signal.throwIfAborted();
      try {
        const stream = model.stream({
          sessionId: this.context.id,
          usageSource: CompactionUsageSource.create({ strategy: "codex" }),
          signal,
          systemPrompt,
          messages: input,
        });
        for await (const _chunk of stream) {
          // The provider produces chunks lazily, and result() only settles once the stream runs.
        }
        response = await stream.result();
        signal.throwIfAborted();
        if (response.error !== undefined) {
          throw new LlmError(response.error);
        }
        break;
      } catch (error) {
        signal.throwIfAborted();
        if (input.length <= 1 || !(LlmErrorInfo.from(error) instanceof ContextOverflowErrorInfo)) {
          throw error;
        }
        input = removeOldestMessage(input);
      }
    }
    const summary = extractText(response.message.content).trim();
    if (response.error !== undefined || summary.length === 0) {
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
      return [...this.retainedUserMessages(messages), summary];
    });
  }

  private retainedUserMessages(messages: readonly Message[]): UserMessage[] {
    const retained: UserMessage[] = [];
    let remaining = this.keepRecentUserTokens;
    for (let index = messages.length - 1; index >= 0 && remaining > 0; index--) {
      const message = messages[index]!;
      if (!(message instanceof UserMessage) || !message.triggersStep) continue;
      const text = extractText(message.content);
      if (text.startsWith(`${SUMMARY_PREFIX}\n`)) continue;
      const bytes = textEncoder.encode(text);
      retained.push(rebuildTextOnly(message, truncateUserText(text, bytes, remaining)));
      remaining = Math.max(remaining - Math.ceil(bytes.length / 4), 0);
    }
    return retained.reverse();
  }
}
