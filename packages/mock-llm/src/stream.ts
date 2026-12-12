import {
  AbortedErrorInfo,
  AssistantMessage,
  BlockChunk,
  LlmError,
  mergeStreamChunk,
  StreamFinishChunk,
  StreamStartChunk,
  TextBlock,
  TextDeltaChunk,
  TextEndChunk,
  TextStartChunk,
  ThinkingBlock,
  ThinkingDeltaChunk,
  ThinkingEndChunk,
  ThinkingStartChunk,
  ToolCallBlock,
  ToolCallDeltaChunk,
  ToolCallEndChunk,
  ToolCallStartChunk,
  UnknownErrorInfo,
  type LlmChunk,
  type LlmErrorInfo,
  type LlmResponse,
  type LlmStream,
  type LlmUsage,
  type ToolDeclaration,
  type ToolResultMessage,
} from "@harness/llm";
import type { ModelRequest } from "@harness/model-provider";
import { toValue, type MaybeRefOrGetter } from "reactivity";
import type { MockChunkSize, MockContext, MockHandlerReturn, MockReply } from "./types.ts";
import {
  abortableSleep,
  estimateUsage,
  extractRequestFacts,
  MockAbortError,
  MockLlmError,
  normalizeMockError,
  sliceString,
  waitUntilAborted,
} from "./utils.ts";

interface QueuedChunk {
  readonly chunk: LlmChunk;
  readonly delayMs?: number;
}

interface OpenBlock {
  readonly kind: "text" | "thinking";
  readonly index: number;
  text: string;
  signature?: string;
  redacted?: boolean;
}

export interface MockStreamPacing {
  readonly chunkSize: MaybeRefOrGetter<MockChunkSize>;
  readonly chunkDelayMs: MaybeRefOrGetter<number>;
  readonly firstTokenDelayMs: MaybeRefOrGetter<number>;
}

export class MockContextImpl implements MockContext {
  readonly request: ModelRequest;
  readonly callIndex: number;
  readonly sessionCallIndex: number;
  readonly lastUserText: string;
  readonly toolResults: readonly ToolResultMessage[];
  readonly allToolResults: readonly ToolResultMessage[];
  readonly tools: readonly ToolDeclaration[];
  readonly signal: AbortSignal | undefined;

  private readonly _pacing: MockStreamPacing;
  private readonly _enqueue: (item: QueuedChunk) => void;
  private readonly _flush: () => Promise<void>;
  private _explicitStopReason: LlmErrorInfo | undefined;
  private _explicitUsage: Partial<LlmUsage> | undefined;
  private _explicitReplayState: unknown;
  private _explicitError: LlmError | undefined;
  private _nextToolIndex = 0;
  private _nextBlockIndex = 0;
  private _openBlock: OpenBlock | undefined;

  constructor(
    request: ModelRequest,
    callIndex: number,
    sessionCallIndex: number,
    pacing: MockStreamPacing,
    enqueue: (item: QueuedChunk) => void,
    flush: () => Promise<void>,
  ) {
    this.request = request;
    this.callIndex = callIndex;
    this.sessionCallIndex = sessionCallIndex;
    this.tools = request.tools ?? [];
    this.signal = request.signal;
    this._pacing = pacing;
    this._enqueue = enqueue;
    this._flush = flush;

    const facts = extractRequestFacts(request.messages);
    this.lastUserText = facts.lastUserText;
    this.toolResults = facts.toolResults;
    this.allToolResults = facts.allToolResults;
  }

  get explicitStopReason(): LlmErrorInfo | undefined {
    return this._explicitStopReason;
  }

  get explicitUsage(): Partial<LlmUsage> | undefined {
    return this._explicitUsage;
  }

  get explicitReplayState(): unknown {
    return this._explicitReplayState;
  }

  get explicitError(): LlmError | undefined {
    return this._explicitError;
  }

  text(delta: string): this {
    if (delta.length === 0) {
      return this;
    }
    const block = this.openBlock("text");
    const size = toValue(this._pacing.chunkSize);
    for (const part of sliceString(delta, size)) {
      block.text += part;
      this._enqueue({ chunk: TextDeltaChunk.create({ index: block.index, delta: part }) });
    }
    return this;
  }

  think(
    delta: string,
    options?: { readonly signature?: string; readonly redacted?: boolean },
  ): this {
    if (delta.length === 0 && options?.signature === undefined && options?.redacted === undefined) {
      return this;
    }
    const block = this.openBlock("thinking");
    if (options?.signature !== undefined) block.signature = options.signature;
    if (options?.redacted !== undefined) block.redacted = options.redacted;
    const size = toValue(this._pacing.chunkSize);
    const parts = delta.length > 0 ? sliceString(delta, size) : [];
    for (const part of parts) {
      block.text += part;
      this._enqueue({ chunk: ThinkingDeltaChunk.create({ index: block.index, delta: part }) });
    }
    return this;
  }

  toolCall(
    name: string,
    args: unknown = {},
    options?: { readonly id?: string; readonly thoughtSignature?: string },
  ): this {
    this.endBlock();
    const index = this._nextBlockIndex++;
    const id = options?.id ?? `call_${this.callIndex}_${++this._nextToolIndex}`;
    const serialized = typeof args === "string" ? args : JSON.stringify(args ?? {});
    this._enqueue({ chunk: ToolCallStartChunk.create({ index, id, name }) });
    const size = toValue(this._pacing.chunkSize);
    for (const part of sliceString(serialized, size)) {
      this._enqueue({ chunk: ToolCallDeltaChunk.create({ index, delta: part }) });
    }
    const block = ToolCallBlock.create({
      id,
      name,
      arguments: serialized,
      thoughtSignature: options?.thoughtSignature,
    });
    this._enqueue({ chunk: ToolCallEndChunk.create({ index, block }) });
    return this;
  }

  chunk(chunk: LlmChunk, delayMs?: number): this {
    if (chunk instanceof StreamStartChunk) return this;
    if (chunk instanceof StreamFinishChunk) {
      this._explicitStopReason = chunk.response.stopReason;
      this._explicitUsage = chunk.response.usage;
      this._explicitReplayState = chunk.response.message.replayState;
      this._explicitError =
        chunk.response.error !== undefined ? normalizeMockError(chunk.response.error) : undefined;
      return this;
    }
    if (chunk instanceof BlockChunk) {
      this.endBlock();
      this._nextBlockIndex = Math.max(this._nextBlockIndex, chunk.index + 1);
    }
    this._enqueue({ chunk, delayMs });
    return this;
  }

  endBlock(): void {
    const block = this._openBlock;
    if (!block) return;
    this._openBlock = undefined;
    const { index } = block;
    this._enqueue({
      chunk:
        block.kind === "text"
          ? TextEndChunk.create({ index, block: TextBlock.create({ text: block.text }) })
          : ThinkingEndChunk.create({
              index,
              block: ThinkingBlock.create({
                thinking: block.text,
                signature: block.signature,
                redacted: block.redacted,
              }),
            }),
    });
  }

  private openBlock(kind: OpenBlock["kind"]): OpenBlock {
    if (this._openBlock?.kind === kind) return this._openBlock;
    this.endBlock();
    const index = this._nextBlockIndex++;
    this._openBlock = { kind, index, text: "" };
    this._enqueue({
      chunk:
        kind === "text" ? TextStartChunk.create({ index }) : ThinkingStartChunk.create({ index }),
    });
    return this._openBlock;
  }

  usage(usage: Partial<LlmUsage>): this {
    this._explicitUsage = { ...this._explicitUsage, ...usage };
    return this;
  }

  replayState(state: unknown): this {
    this._explicitReplayState = state;
    return this;
  }

  stopReason(reason: LlmErrorInfo): this {
    this._explicitStopReason = reason;
    return this;
  }

  fail(message: string, options?: { readonly retryable?: boolean }): never {
    throw new MockLlmError(message, options);
  }

  async sleep(ms: number): Promise<void> {
    await this._flush();
    await abortableSleep(ms, this.signal);
  }

  async flush(): Promise<void> {
    await this._flush();
  }

  async waitForAbort(): Promise<void> {
    await this._flush();
    await waitUntilAborted(this.signal);
  }

  applyReply(reply: MockReply): void {
    if (reply.thinking !== undefined) {
      this.think(reply.thinking, { signature: reply.thinkingSignature });
    }
    if (reply.text !== undefined) {
      this.text(reply.text);
    }
    if (reply.toolCalls !== undefined) {
      for (const tc of reply.toolCalls) {
        this.toolCall(tc.name, tc.arguments, {
          id: tc.id,
          thoughtSignature: tc.thoughtSignature,
        });
      }
    }
    if (reply.usage !== undefined) {
      this.usage(reply.usage);
    }
    if (reply.replayState !== undefined) {
      this.replayState(reply.replayState);
    }
    if (reply.stopReason !== undefined) {
      this.stopReason(reply.stopReason);
    }
    if (reply.error !== undefined) {
      this._explicitError = normalizeMockError(reply.error);
      if (this._explicitStopReason === undefined) {
        this._explicitStopReason = this._explicitError.info;
      }
    }
  }
}

export async function applyMockHandlerReturn(
  ctx: MockContextImpl,
  returned: MockHandlerReturn,
): Promise<void> {
  if (returned === undefined) {
    return;
  }
  if (typeof returned === "string") {
    ctx.text(returned);
    return;
  }
  if (returned.delayMs !== undefined && returned.delayMs > 0) {
    await ctx.sleep(returned.delayMs);
  }
  ctx.applyReply(returned);
}

export interface RunMockStreamOptions {
  readonly provider?: string;
  readonly request: ModelRequest;
  readonly callIndex: number;
  readonly sessionCallIndex: number;
  readonly pacing: MockStreamPacing;
  readonly sessionPrefixCache: Map<string, readonly string[]>;
  readonly execute: (ctx: MockContextImpl) => Promise<MockHandlerReturn>;
  readonly onFinish: (response: LlmResponse) => void;
}

export function runMockStream(options: RunMockStreamOptions): LlmStream {
  const {
    provider,
    request,
    callIndex,
    sessionCallIndex,
    pacing,
    sessionPrefixCache,
    execute,
    onFinish,
  } = options;
  const signal = request.signal;

  const emittedChunks: LlmChunk[] = [];
  const waiters: Array<(result: IteratorResult<LlmChunk>) => void> = [];
  let finished = false;

  let settleResult!: (res: LlmResponse) => void;
  const resultPromise = new Promise<LlmResponse>((resolve) => {
    settleResult = resolve;
  });

  const pushStreamChunk = (chunk: LlmChunk) => {
    if (finished) return;
    const waiter = waiters.shift();
    if (waiter !== undefined) {
      waiter({ value: chunk, done: false });
    } else {
      emittedChunks.push(chunk);
    }
    if (chunk instanceof StreamFinishChunk) {
      finished = true;
      while (waiters.length > 0) {
        waiters.shift()!({ value: undefined, done: true });
      }
    }
  };

  const outboundQueue: QueuedChunk[] = [];
  let pacerRunning = false;
  let firstChunkSent = false;
  let aborted = Boolean(signal?.aborted);
  const flushWaiters: Array<() => void> = [];

  let draft: AssistantMessage | undefined;

  let ctxRef!: MockContextImpl;

  const resolveFlushWaiters = () => {
    if (outboundQueue.length === 0 && !pacerRunning) {
      while (flushWaiters.length > 0) {
        flushWaiters.shift()!();
      }
    }
  };

  const drainOutbound = async () => {
    if (pacerRunning) return;
    pacerRunning = true;
    try {
      while (outboundQueue.length > 0 && !aborted && !finished) {
        const item = outboundQueue.shift()!;
        const delayMs =
          item.delayMs !== undefined
            ? item.delayMs
            : firstChunkSent
              ? toValue(pacing.chunkDelayMs)
              : toValue(pacing.firstTokenDelayMs);
        if (delayMs > 0) {
          try {
            await abortableSleep(delayMs, signal);
          } catch {
            aborted = true;
            break;
          }
        }
        if (aborted || finished) break;
        firstChunkSent = true;
        draft = mergeStreamChunk(draft, item.chunk);
        pushStreamChunk(item.chunk);
      }
    } finally {
      pacerRunning = false;
      resolveFlushWaiters();
    }
  };

  const enqueueOutbound = (item: QueuedChunk) => {
    if (aborted || finished) return;
    outboundQueue.push(item);
    void drainOutbound();
  };

  const flushOutbound = async (): Promise<void> => {
    if (aborted || finished) return;
    if (outboundQueue.length === 0 && !pacerRunning) {
      return;
    }
    await new Promise<void>((resolve) => {
      flushWaiters.push(resolve);
      void drainOutbound();
    });
  };

  ctxRef = new MockContextImpl(
    request,
    callIndex,
    sessionCallIndex,
    pacing,
    enqueueOutbound,
    flushOutbound,
  );

  const onAbort = () => {
    aborted = true;
    outboundQueue.length = 0;
    while (flushWaiters.length > 0) {
      flushWaiters.shift()!();
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const finalize = (errorInfo?: LlmErrorInfo) => {
    signal?.removeEventListener("abort", onAbort);
    const contentBlocks = [...(draft?.content ?? [])];

    const estimated = estimateUsage(request, contentBlocks, sessionPrefixCache);
    const explicitUsage = ctxRef.explicitUsage;
    const inputTokens = explicitUsage?.inputTokens ?? estimated.inputTokens;
    const outputTokens = explicitUsage?.outputTokens ?? estimated.outputTokens;
    const cacheReadTokens = explicitUsage?.cacheReadTokens ?? estimated.cacheReadTokens;
    const cacheWriteTokens = explicitUsage?.cacheWriteTokens ?? estimated.cacheWriteTokens;
    const usage: LlmUsage = {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens:
        explicitUsage?.totalTokens ??
        inputTokens + outputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0),
    };

    const replayState = ctxRef.explicitReplayState;
    const response: LlmResponse = {
      message: AssistantMessage.create({
        content: contentBlocks,
        provider,
        model: request.model,
        replayState,
      }),
      error: errorInfo,
      usage,
    };

    onFinish(response);
    settleResult(response);
    pushStreamChunk(StreamFinishChunk.create({ response }));
  };

  pushStreamChunk(StreamStartChunk.create());
  void (async () => {
    if (aborted) {
      finalize(AbortedErrorInfo.create({}));
      return;
    }

    let caughtError: unknown;
    let hasError = false;
    try {
      const returned = await execute(ctxRef);
      if (!aborted) {
        await applyMockHandlerReturn(ctxRef, returned);
      }
      if (!aborted) {
        ctxRef.endBlock();
        await flushOutbound();
      }
    } catch (err) {
      caughtError = err;
      hasError = true;
      if (!aborted) {
        ctxRef.endBlock();
        await flushOutbound();
      }
    }

    if (aborted || signal?.aborted || caughtError instanceof MockAbortError) {
      finalize(AbortedErrorInfo.create({}));
      return;
    }

    if (hasError) {
      const llmError =
        caughtError instanceof MockLlmError
          ? normalizeMockError({
              message: caughtError.message,
              retryable: caughtError.retryable,
              cause: caughtError,
            })
          : caughtError instanceof LlmError
            ? caughtError
            : normalizeMockError({
                message: caughtError instanceof Error ? caughtError.message : String(caughtError),
                cause: caughtError,
              });
      finalize(llmError.info);
      return;
    }

    if (ctxRef.explicitError !== undefined) {
      finalize(ctxRef.explicitStopReason ?? ctxRef.explicitError.info);
      return;
    }

    finalize(ctxRef.explicitStopReason);
  })();

  let readIndex = 0;

  return {
    result: () => resultPromise,
    [Symbol.asyncIterator](): AsyncIterator<LlmChunk> {
      return {
        next(): Promise<IteratorResult<LlmChunk>> {
          if (readIndex < emittedChunks.length) {
            const value = emittedChunks[readIndex++]!;
            return Promise.resolve({ value, done: false });
          }
          if (finished) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise<IteratorResult<LlmChunk>>((resolve) => {
            waiters.push(resolve);
          });
        },
      };
    },
  };
}
