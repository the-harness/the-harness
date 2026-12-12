```ts
class ScriptedMockLlmProvider extends ModelProvider {
  readonly requests: MockRequestRecord[]; // reactive list of recorded requests
  readonly activeStreams: MockActiveStream[]; // reactive list of active streams
  readonly transcriptProblems: MockTranscriptProblem[];
  override readonly models: readonly LlmModelInfo[];
  constructor(handlerOrOptions?: MockHandler | ScriptedMockLlmOptions);
  use(middleware: MockMiddleware): void; // registers programmatic onion middleware in the current EffectScope; unregisters on dispose
  enqueue(...steps: readonly MockStep[]): this; // appends one-shot scripted steps
  clearQueue(): this;
  clearRequests(): this;
  waitForRequest(
    countOrPredicate?: number | ((record: MockRequestRecord) => boolean),
    signal?: AbortSignal,
  ): Promise<MockRequestRecord>;
  override setupModel(modelId: string): void;
  verify(options?: MockVerifyOptions): void; // checks unconsumed queue, active streams, and conversation pairing invariants
}

class SyntheticMockLlmProvider extends ScriptedMockLlmProvider {
  constructor(options?: SyntheticMockLlmOptions); // built-in echo / synthetic-text / synthetic-thinking / synthetic-tools / synthetic-chaos presets and custom generators
}

class ReplayMockLlmProvider extends ScriptedMockLlmProvider {
  readonly recording: LlmRecording;
  constructor(options: ReplayMockLlmOptions); // supports match / sequential / session / custom matching and instant / recorded / paceMs timing replay
  resetReplay(): this;
}

class RecordingLlmProvider extends ModelProvider {
  readonly inner: ModelProvider;
  readonly recording: LlmRecording;
  override readonly models: readonly LlmModelInfo[];
  constructor(inner: RecordingTarget, options?: RecordingLlmProviderOptions); // accepts a ModelProvider instance or a ServiceConstructor / Descriptor instantiated in the current Scope
  override setupModel(modelId: string): void;
}

class LlmRecording {
  readonly version: 1;
  readonly entries: RecordedEntry[]; // reactive array of recorded entries
  constructor(entries?: readonly RecordedEntry[]);
  static deserialize(raw: string): LlmRecording;
  static snapshot(request: ModelRequest): RecordedRequestSnapshot;
  toJSON(): { readonly version: 1; readonly entries: readonly RecordedEntry[] };
  serialize(): string;
}

class MockGate {
  readonly isWaiting: boolean;
  readonly waitCount: number;
  readonly arrived: Promise<void>;
  wait(signal?: AbortSignal): Promise<void>;
  release(): void;
  reject(error?: unknown): void;
}

interface MockContext {
  readonly request: ModelRequest;
  readonly callIndex: number;
  readonly sessionCallIndex: number;
  readonly lastUserText: string;
  readonly toolResults: readonly ToolResultMessage[];
  readonly allToolResults: readonly ToolResultMessage[];
  readonly tools: readonly ToolDeclaration[];
  readonly signal: AbortSignal | undefined;
  text(delta: string): this;
  think(
    delta: string,
    options?: { readonly signature?: string; readonly redacted?: boolean },
  ): this;
  toolCall(
    name: string,
    args?: unknown,
    options?: { readonly id?: string; readonly thoughtSignature?: string },
  ): this;
  chunk(chunk: LlmChunk, delayMs?: number): this;
  usage(usage: Partial<LlmUsage>): this;
  replayState(state: unknown): this;
  stopReason(reason: LlmErrorInfo): this;
  fail(message: string, options?: { readonly retryable?: boolean }): never;
  sleep(ms: number): Promise<void>;
  flush(): Promise<void>;
  waitForAbort(): Promise<void>;
}
```
