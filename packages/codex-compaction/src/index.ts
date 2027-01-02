// Copyright 2025 OpenAI. Portions (SUMMARIZATION_PROMPT, SUMMARY_PREFIX, and compaction protocol) adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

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
import { ModelInput, type ModelInputBuildOptions } from "@harness/model-input";
export { CompactionUsageSource } from "@harness/compaction-slices";
import { Context } from "@harness/context";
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
  readonly baseInstructions: HookSlot<void, string | undefined>;
  readonly maxTokens: HookSlot<void, number | undefined>;
}

export interface CodexCompactionOptions {
  readonly compactPrompt?: string;
  readonly keepRecentUserTokens?: number;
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
    baseInstructions: new HookSlot(),
    maxTokens: new HookSlot(),
  };

  private readonly context = inject(Context);
  private readonly contextSize = inject(ContextSizeService);
  private readonly modelSelection = inject(ModelSelectionService);
  private readonly notice = optionalInject(CompactionNoticeService);
  readonly slices = new CompactionSliceTable("codex", codexCompactionSliceSchema);
  private readonly compactPrompt: string;
  private readonly keepRecentUserTokens: number;
  private readonly lifetime = new AbortController();
  private pendingCompaction: Promise<CodexCompactionSlice | undefined> | undefined;

  constructor(options: CodexCompactionOptions = {}) {
    this.compactPrompt = options.compactPrompt ?? SUMMARIZATION_PROMPT;
    this.keepRecentUserTokens = options.keepRecentUserTokens ?? DEFAULT_KEEP_RECENT_USER_TOKENS;
    onScopeDispose(() => this.lifetime.abort());
  }

  readActiveWindow(upToIndex?: number): Promise<SliceWindow<CodexCompactionSlice>> {
    return readSliceWindow(this.context, this.slices, upToIndex);
  }

  async latestSlice(upToIndex?: number): Promise<CodexCompactionSlice | undefined> {
    return (await this.readActiveWindow(upToIndex)).slice;
  }

  // The committed window the model sees: the latest slice followed by the newer entries.
  async activeMessages(upToIndex?: number): Promise<Message[]> {
    const { slice, tailEntries } = await this.readActiveWindow(upToIndex);
    return [
      ...(slice?.systemMessages ?? []),
      ...(slice?.messages ?? []),
      ...tailEntries.map((entry) => entry.message),
    ];
  }

  async estimateActiveSize(upToIndex: number = this.context.length - 1): Promise<number> {
    const messages = await this.activeMessages(upToIndex);
    if (upToIndex >= this.context.length - 1) messages.push(...this.context.pending);
    const systemPrompt = this.hooks.baseInstructions.run(undefined, () => undefined);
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
        (entry) =>
          !(entry.message instanceof CompactionNoticeMessage) &&
          !(entry.message instanceof NoticeMessage),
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
            .filter(
              (msg) => !(msg instanceof CompactionNoticeMessage) && !(msg instanceof NoticeMessage),
            ),
          ...this.context.pending,
        ];
        const sys = this.hooks.baseInstructions.run(undefined, () => undefined);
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
    const systemPrompt = this.hooks.baseInstructions.run(undefined, () => undefined);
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

export class CodexModelInput extends ModelInput {
  private readonly compaction = inject(CodexCompactionService);
  private seenSummary: Message | undefined;

  // Codex compacts before the incoming turn, so a freshly installed summary belongs right
  // before the current user message rather than after it.
  override async build(signal: AbortSignal, options?: ModelInputBuildOptions): Promise<Message[]> {
    const messages = await super.build(signal, options);
    const summary = messages.findLast((message) => message instanceof CodexCompactionSummaryMessage);
    if (summary === undefined || summary === this.seenSummary || messages.at(-1) !== summary) {
      return messages;
    }
    if (options?.commit !== false) this.seenSummary = summary;
    const lastRealUser = messages.findLastIndex(
      (message) =>
        message instanceof UserMessage &&
        !(message instanceof CodexCompactionSummaryMessage) &&
        message.triggersStep,
    );
    if (lastRealUser >= 0) {
      messages.splice(messages.length - 1, 1);
      messages.splice(lastRealUser, 0, summary);
    }
    return messages;
  }

  protected override async load(signal: AbortSignal): Promise<Message[]> {
    const lastIndex = this.context.length - 1;
    const maxTokens = this.compaction.hooks.maxTokens.run(undefined, () => undefined);
    if (lastIndex >= 0 && maxTokens !== undefined) {
      const activeSize = await this.compaction.estimateActiveSize(lastIndex);
      if (activeSize >= maxTokens) {
        await this.compaction.compact({ reason: "threshold", throughIndex: lastIndex, signal });
      }
    }
    return this.compaction.activeMessages();
  }
}
