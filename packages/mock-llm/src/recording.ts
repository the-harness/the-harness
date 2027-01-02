import { brand } from "@harness/brand";
import {
  createDescriptor,
  CurrentScope,
  Descriptor,
  inject,
  InstantiationService,
  useServices,
  type ServiceConstructor,
} from "@harness/di";
import {
  AbortedErrorInfo,
  LlmError,
  MessageMeta,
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
} from "@harness/llm";
import { ModelService, type LlmModelInfo, type ModelId, type ModelProviderId } from "@harness/model";
import {
  DelegatingModelService,
  ModelProvider,
  type ModelRequest,
} from "@harness/model-provider";
import { projectSystemPrompt } from "@harness/llm-system-prompt";
import { projectToolUpdates } from "@harness/llm-tool-update";
import type { SessionId } from "@harness/session-manager/types";
import {
  deserializeValue,
  ExtensibleFields,
  ExtensibleVariants,
  serializeValue,
  type SerializedVariant,
} from "@harness/variants";
import { shallowReactive, toValue, type MaybeRefOrGetter } from "reactivity";
import { ScriptedMockLlmProvider, type MockVerifyOptions } from "./scripted.ts";
import type {
  MockContext,
  MockHandlerReturn,
  MockModelConfig,
  ScriptedMockLlmOptions,
} from "./types.ts";
import { extractRequestFacts, MockLlmError, normalizeMockError } from "./utils.ts";

export interface RecordedChunk {
  readonly offsetMs: number;
  readonly chunk: LlmChunk;
}

export interface RecordedRequestSnapshot {
  readonly provider?: ModelProviderId;
  readonly model: ModelId;
  readonly sessionId?: SessionId;
  readonly systemPrompt?: string;
  readonly toolNames: readonly string[];
  readonly lastUserText: string;
  readonly toolResultCount: number;
  readonly messageCount: number;
  readonly messages: readonly SerializedVariant[];
}

export interface RecordedEntry {
  readonly id: string;
  readonly recordedAt: string;
  readonly request: RecordedRequestSnapshot;
  readonly chunks: readonly RecordedChunk[];
  readonly stopReason?: LlmErrorInfo;
  readonly usage?: LlmUsage;
  readonly error?: LlmError | { readonly message: string; readonly retryable?: boolean };
  readonly meta?: Record<string, unknown>;
}

export class LlmRecording {
  readonly version = 1 as const;
  readonly entries: RecordedEntry[];

  constructor(entries: readonly RecordedEntry[] = []) {
    this.entries = shallowReactive([...entries]);
  }

  static deserialize(raw: string): LlmRecording {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== 1 ||
      !Array.isArray((parsed as { entries?: unknown }).entries)
    ) {
      throw new Error("Invalid recording JSON: expected { version: 1, entries: [...] }");
    }
    const entries = (parsed as { entries: RecordedEntry[] }).entries.map((entry) => ({
      ...entry,
      chunks: entry.chunks.map((item) => ({
        ...item,
        chunk: deserializeValue(item.chunk) as LlmChunk,
      })),
      ...(entry.error !== undefined ? { error: normalizeMockError(entry.error) } : {}),
    }));
    return new LlmRecording(entries);
  }

  static snapshot(request: ModelRequest, provider?: ModelProviderId): RecordedRequestSnapshot {
    const facts = extractRequestFacts(request.messages);
    const { systemPrompt } = projectSystemPrompt(request.messages, false);
    const { tools } = projectToolUpdates(request.messages, undefined);
    return {
      provider,
      model: request.model,
      systemPrompt,
      toolNames: tools.map((t) => t.name),
      lastUserText: facts.lastUserText,
      toolResultCount: facts.toolResults.length,
      messageCount: request.messages.length,
      messages: request.messages.map((msg) => ExtensibleVariants.serialize(msg)),
    };
  }

  toJSON(): { readonly version: 1; readonly entries: readonly RecordedEntry[] } {
    return {
      version: 1,
      entries: this.entries.map((entry) => ({
        ...entry,
        chunks: entry.chunks.map((item) => ({
          ...item,
          chunk: serializeValue(item.chunk) as LlmChunk,
        })),
        ...(entry.error instanceof LlmError
          ? {
              error: {
                message: entry.error.message,
                retryable: entry.error.info.retry !== undefined,
              },
            }
          : {}),
      })),
    };
  }

  serialize(): string {
    return JSON.stringify(this.toJSON(), null, 2);
  }
}

export interface RecordingLlmProviderOptions {
  readonly recording?: LlmRecording;
  readonly redact?: (snapshot: RecordedRequestSnapshot) => RecordedRequestSnapshot;
  readonly onRecord?: (entry: RecordedEntry, recording: LlmRecording) => void;
}

export type ReplayTiming = "instant" | "recorded" | { readonly paceMs: number };

export type ReplayMatcher = (
  ctx: MockContext,
  remaining: readonly RecordedEntry[],
) => RecordedEntry | undefined;

export type ReplayStrategy = "match" | "sequential" | "session" | ReplayMatcher;

export interface ReplayMockLlmOptions extends Omit<ScriptedMockLlmOptions, "handler"> {
  readonly recording: MaybeRefOrGetter<LlmRecording> | readonly RecordedEntry[] | string;
  readonly strategy?: ReplayStrategy;
  readonly timing?: MaybeRefOrGetter<ReplayTiming>;
  readonly consumeOnce?: boolean;
  readonly strict?: boolean;
  readonly transformChunk?: (chunk: LlmChunk, ctx: MockContext, entry: RecordedEntry) => LlmChunk;
}

function chunksFromResponse(response: LlmResponse): RecordedChunk[] {
  const chunks: LlmChunk[] = [];
  response.message.content.forEach((block, index) => {
    if (block instanceof ThinkingBlock) {
      chunks.push(ThinkingStartChunk.create({ index }));
      if (block.thinking) chunks.push(ThinkingDeltaChunk.create({ index, delta: block.thinking }));
      chunks.push(ThinkingEndChunk.create({ index, block }));
    } else if (block instanceof TextBlock) {
      chunks.push(TextStartChunk.create({ index }));
      if (block.text) chunks.push(TextDeltaChunk.create({ index, delta: block.text }));
      chunks.push(TextEndChunk.create({ index, block }));
    } else if (block instanceof ToolCallBlock) {
      chunks.push(ToolCallStartChunk.create({ index, id: block.id, name: block.name }));
      if (block.arguments) {
        chunks.push(ToolCallDeltaChunk.create({ index, delta: block.arguments }));
      }
      chunks.push(ToolCallEndChunk.create({ index, block }));
    }
  });
  return chunks.map((chunk) => ({ offsetMs: 0, chunk }));
}

export type RecordingTarget =
  | ModelProvider
  | ServiceConstructor<ModelProvider>
  | Descriptor<ModelProvider>;

export class RecordingLlmProvider extends ModelProvider {
  readonly inner: ModelProvider;
  readonly recording: LlmRecording;
  protected readonly options: RecordingLlmProviderOptions;

  constructor(inner: RecordingTarget, options: RecordingLlmProviderOptions = {}) {
    super();
    if (inner instanceof Descriptor) {
      this.inner = inject(InstantiationService).createInstance(inner.ctor, ...inner.staticArguments);
    } else if (typeof inner === "function") {
      this.inner = inject(InstantiationService).createInstance(inner);
    } else {
      this.inner = inner;
    }
    this.options = options;
    this.recording = options.recording ?? new LlmRecording();
  }

  override get models(): readonly LlmModelInfo[] {
    return this.inner.models;
  }

  // The inner service lives in a child scope so this one can wrap it under the same id.
  override setupModel(modelId: ModelId): void {
    const innerScope = inject(CurrentScope).createChild();
    innerScope.setup(() => this.inner.setupModel(modelId));
    useServices([
      [
        ModelService,
        createDescriptor(DelegatingModelService, modelId, {
          models: this.models,
          stream: (request) => this.recordStream(request, innerScope.get(ModelService).stream(request)),
        }),
      ],
    ]);
  }

  private recordStream(request: ModelRequest, innerStream: LlmStream): LlmStream {
    const startedAt = performance.now();
    const rawSnapshot = LlmRecording.snapshot(
      request,
      this.inner.models.find((model) => model.id === request.model)?.provider,
    );
    const snapshot =
      this.options.redact !== undefined ? this.options.redact(rawSnapshot) : rawSnapshot;
    const chunks: RecordedChunk[] = [];
    let committed = false;

    const commit = (
      stopReason: LlmErrorInfo | undefined,
      recordedChunks: readonly RecordedChunk[],
      response?: LlmResponse,
      error?: LlmError,
    ) => {
      if (committed) return;
      committed = true;
      const serializedMeta = response
        ? ExtensibleFields.serialize(response.message.meta, serializeValue)
        : undefined;
      const entry: RecordedEntry = {
        id: crypto.randomUUID(),
        recordedAt: new Date().toISOString(),
        request: snapshot,
        chunks: [...recordedChunks],
        stopReason: response?.error ?? stopReason,
        usage: response?.usage,
        error: error ?? (response?.error ? new LlmError(response.error) : undefined),
        meta: serializedMeta && Object.keys(serializedMeta).length > 0 ? serializedMeta : undefined,
      };
      this.recording.entries.push(entry);
      this.options.onRecord?.(entry, this.recording);
    };

    const result = async (): Promise<LlmResponse> => {
      try {
        const res = await innerStream.result();
        if (!committed) commit(res.error, chunksFromResponse(res), res);
        return res;
      } catch (err) {
        const isAborted = Boolean(request.signal?.aborted);
        commit(
          isAborted ? AbortedErrorInfo.create({}) : UnknownErrorInfo.create({}),
          chunks,
          undefined,
          new LlmError(err instanceof Error ? err.message : String(err), { cause: err }),
        );
        throw err;
      }
    };

    return {
      result,
      [Symbol.asyncIterator](): AsyncIterator<LlmChunk> {
        const innerIter = innerStream[Symbol.asyncIterator]();
        return {
          async next(): Promise<IteratorResult<LlmChunk>> {
            try {
              const step = await innerIter.next();
              if (committed) return step;
              if (step.done) {
                commit(request.signal?.aborted ? AbortedErrorInfo.create({}) : undefined, chunks);
                return step;
              }
              const chunk = step.value;
              if (chunk instanceof StreamFinishChunk) {
                const recorded = chunks.length === 0 ? chunksFromResponse(chunk.response) : chunks;
                commit(chunk.response.error, recorded, chunk.response);
              } else if (!(chunk instanceof StreamStartChunk)) {
                const offsetMs = Math.max(0, Math.round(performance.now() - startedAt));
                chunks.push({ offsetMs, chunk });
              }
              return step;
            } catch (err) {
              const isAborted = Boolean(request.signal?.aborted);
              commit(
                isAborted ? AbortedErrorInfo.create({}) : UnknownErrorInfo.create({}),
                chunks,
                undefined,
                new LlmError(err instanceof Error ? err.message : String(err), { cause: err }),
              );
              throw err;
            }
          },
          async return(value?: unknown): Promise<IteratorResult<LlmChunk>> {
            try {
              if (innerIter.return !== undefined) {
                return await innerIter.return(value);
              }
              return { value: undefined, done: true };
            } finally {
              commit(AbortedErrorInfo.create({}), chunks);
            }
          },
        };
      },
    };
  }
}

export class ReplayMockLlmProvider extends ScriptedMockLlmProvider {
  protected readonly replayOptions: ReplayMockLlmOptions;
  protected readonly staticRecording: LlmRecording | undefined;
  protected readonly consumedIds = new Set<string>();
  protected readonly sessionGroups = new Map<string, string>();

  constructor(options: ReplayMockLlmOptions) {
    super({
      ...options,
      providerId: options.providerId ?? brand<ModelProviderId>("mock-replay"),
    });
    this.replayOptions = options;
    if (typeof options.recording === "string") {
      this.staticRecording = LlmRecording.deserialize(options.recording);
    } else if (Array.isArray(options.recording)) {
      this.staticRecording = new LlmRecording(options.recording);
    }
  }

  get recording(): LlmRecording {
    return this.resolveRecording();
  }

  protected resolveRecording(): LlmRecording {
    if (this.staticRecording !== undefined) {
      return this.staticRecording;
    }
    return toValue(this.replayOptions.recording as MaybeRefOrGetter<LlmRecording>);
  }

  protected override defaultModels(): readonly (MockModelConfig | LlmModelInfo)[] {
    const recording = this.resolveRecording();
    const seen = new Set<string>();
    const models: MockModelConfig[] = [];
    for (const entry of recording.entries) {
      if (!seen.has(entry.request.model)) {
        seen.add(entry.request.model);
        models.push({ id: entry.request.model, name: entry.request.model });
      }
    }
    return models.length > 0 ? models : [{ id: "mock-replay", name: "Mock Replay" }];
  }

  resetReplay(): this {
    this.consumedIds.clear();
    this.sessionGroups.clear();
    return this;
  }

  protected getRemainingEntries(recording: LlmRecording): readonly RecordedEntry[] {
    if (this.replayOptions.consumeOnce === false) {
      return recording.entries;
    }
    return recording.entries.filter((entry) => !this.consumedIds.has(entry.id));
  }

  protected pickEntry(
    ctx: MockContext,
    remaining: readonly RecordedEntry[],
  ): RecordedEntry | undefined {
    const strategy = this.replayOptions.strategy ?? "match";
    if (typeof strategy === "function") {
      return strategy(ctx, remaining);
    }
    if (strategy === "sequential") {
      return remaining[0];
    }
    if (strategy === "session") {
      const liveSession = "";
      let recordedSession = this.sessionGroups.get(liveSession);
      if (recordedSession === undefined) {
        const boundSessions = new Set(this.sessionGroups.values());
        const nextEntry = remaining.find(
          (entry) => !boundSessions.has(entry.request.sessionId ?? ""),
        );
        if (nextEntry === undefined) {
          return undefined;
        }
        recordedSession = nextEntry.request.sessionId ?? "";
        this.sessionGroups.set(liveSession, recordedSession);
      }
      return remaining.find((entry) => (entry.request.sessionId ?? "") === recordedSession);
    }

    const byContent = remaining.filter(
      (entry) =>
        entry.request.lastUserText === ctx.lastUserText &&
        entry.request.toolResultCount === ctx.toolResults.length,
    );
    if (byContent.length === 0) {
      return undefined;
    }
    return byContent.find((entry) => entry.request.model === ctx.request.model) ?? byContent[0];
  }

  protected override resolveDefault(ctx: MockContext): MockHandlerReturn {
    const recording = this.resolveRecording();
    const remaining = this.getRemainingEntries(recording);
    const entry = this.pickEntry(ctx, remaining);
    if (entry === undefined) {
      throw new MockLlmError(
        `no recorded entry matched request #${ctx.callIndex} (model='${ctx.request.model}', toolResults=${ctx.toolResults.length}, remaining=${remaining.length})`,
      );
    }

    if (this.replayOptions.consumeOnce !== false) {
      this.consumedIds.add(entry.id);
    }

    const timing = toValue(this.replayOptions.timing ?? "instant");
    let prevOffsetMs = 0;

    for (const item of entry.chunks) {
      let delayMs = 0;
      if (timing === "recorded") {
        delayMs = Math.max(0, item.offsetMs - prevOffsetMs);
        prevOffsetMs = item.offsetMs;
      } else if (typeof timing === "object") {
        delayMs = timing.paceMs;
      }
      const chunk =
        this.replayOptions.transformChunk !== undefined
          ? this.replayOptions.transformChunk(item.chunk, ctx, entry)
          : item.chunk;
      ctx.chunk(chunk, delayMs);
    }

    if (entry.usage !== undefined) {
      ctx.usage(entry.usage);
    }
    if (entry.meta !== undefined) {
      ctx.meta(MessageMeta.deserialize(entry.meta, deserializeValue));
    }
    if (entry.error !== undefined) {
      return {
        stopReason: entry.stopReason,
        error: entry.error,
      };
    }
    if (entry.stopReason !== undefined) {
      ctx.stopReason(entry.stopReason);
    }
    return undefined;
  }

  protected override collectVerificationErrors(options: MockVerifyOptions): string[] {
    const failures = super.collectVerificationErrors(options);
    if (this.replayOptions.strict !== false && this.replayOptions.consumeOnce !== false) {
      const remaining = this.getRemainingEntries(this.resolveRecording());
      if (remaining.length > 0) {
        failures.push(`${remaining.length} recorded entry(ies) were never replayed`);
      }
    }
    return failures;
  }
}
