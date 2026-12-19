import { brand } from "@harness/brand";
import { CurrentScope, inject, optionalInject } from "@harness/di";
import {
  extractText,
  SystemMessage,
  TextBlock,
  UserMessage,
  type ContentBlock,
} from "@harness/llm";
import {
  MaxTokensField,
  ModelMaxTokensField,
  ModelOptions,
  ModelService,
  type LlmModelInfo,
  type ModelId,
} from "@harness/model";
import { ModelProviderManager } from "@harness/model-provider";
import {
  ModelSelectionService,
  ReasoningCapabilityField,
  ReasoningField,
  sessionModelIdField,
} from "@harness/model-selection";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { getCurrentScope, onScopeDispose, watch } from "reactivity";
import {
  SessionTitleUsageSource,
  sessionTitleField,
  sessionTitleSourceField,
  type SessionTitleSource,
} from "./types.ts";

export {
  SessionTitleUsageSource,
  sessionTitleField,
  sessionTitleSourceField,
  type SessionTitleSource,
} from "./types.ts";

const FALLBACK_MAX_CHARS = 42;
const MIN_LLM_INPUT_CHARS = 10;
const MAX_INPUT_CHARS = 1200;
const MAX_TITLE_CHARS = 100;
const MAX_OUTPUT_TOKENS = 128;
const MAX_REASONING_OUTPUT_TOKENS = 1024;
const TIMEOUT_MS = 20_000;

const SYSTEM_PROMPT = [
  "Generate a concise, single-line title for the user's request.",
  "Use the same language as the user's message.",
  "Aim for 3-7 words (or equivalent length in CJK).",
  "Preserve proper nouns, file names, and technical terms.",
  "Do not answer the request.",
  "Output only the plain-text title with no quotes, markdown, or trailing punctuation.",
].join(" ");

export class SessionTitleService {
  private readonly sessions = inject(SessionManager);
  private readonly llm = inject(ModelProviderManager);
  private readonly selection = optionalInject(ModelSelectionService);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly owner = getCurrentScope();
  private readonly generation = new AbortController();
  private readonly sessionId =
    optionalInject(SessionDigestService)?.id ?? brand<SessionId>(inject(CurrentScope).id);
  private applying = false;

  constructor() {
    onScopeDispose(() => this.generation.abort());
    watch(
      () => this.digestStore?.digests.get(this.sessionId)?.get(sessionTitleField),
      (title) => {
        if (this.applying || title === undefined || !this.owner?.active) return;
        this.generation.abort();
        const digest = this.digestStore?.digests.get(this.sessionId);
        if (digest && digest.get(sessionTitleSourceField) === undefined) {
          digest.set(sessionTitleSourceField, "custom");
        }
      },
      { flush: "sync" },
    );
  }

  generateTitle(
    input: string | readonly ContentBlock[],
    options?: { readonly signal?: AbortSignal; readonly modelId?: ModelId },
  ): void {
    if (this.generation.signal.aborted) return;
    const session = this.sessions.sessions.get(this.sessionId);
    const digest = this.digestStore?.get(this.sessionId);
    if (!session || digest?.get(sessionTitleField) !== undefined) return;

    const normalized = normalizeInput(extractInputText(input));
    const fallback = buildFallbackTitle(normalized);
    this.applyTitle(fallback, "fallback");

    if (options?.signal?.aborted || this.generation.signal.aborted) return;
    if (normalized.length < MIN_LLM_INPUT_CHARS) return;

    const model = this.resolveModel(options?.modelId);
    if (model) void this.generateAsync(normalized, model, fallback, options?.signal);
  }

  rename(title: string): void {
    const trimmed = title.trim();
    if (!trimmed || !this.owner?.active) return;
    this.generation.abort();
    this.applyTitle(trimmed, "custom");
  }

  private applyTitle(title: string, source: SessionTitleSource): void {
    if (!this.owner?.active) return;
    const digest = this.digestStore?.get(this.sessionId);
    if (!digest) return;
    this.applying = true;
    try {
      digest.set(sessionTitleField, title);
      digest.set(sessionTitleSourceField, source);
    } finally {
      this.applying = false;
    }
  }

  private resolveModel(modelId?: ModelId): LlmModelInfo | undefined {
    const models = this.llm.models;
    const targetId =
      modelId ??
      this.selection?.current ??
      this.digestStore?.digests.get(this.sessionId)?.get(sessionModelIdField);
    if (targetId) {
      const matched = models.find((m) => m.id === targetId || `${m.provider}/${m.id}` === targetId);
      if (matched) return matched;
    }
    return models[0];
  }

  private async generateAsync(
    input: string,
    model: LlmModelInfo,
    fallback: string,
    externalSignal?: AbortSignal,
  ): Promise<void> {
    const signals = [this.generation.signal, AbortSignal.timeout(TIMEOUT_MS)];
    if (externalSignal) signals.push(externalSignal);
    const signal = AbortSignal.any(signals);

    try {
      const supported = model.get(ReasoningCapabilityField)?.supported;
      const reasoning = Array.isArray(supported)
        ? supported[0]
        : supported
          ? false
          : undefined;
      const scope = this.llm.getModelScope(model.id);
      if (!scope) return;
      await scope.ready();
      if (signal.aborted) return;

      const options = new ModelOptions().set(MaxTokensField, resolveTitleMaxTokens(model));
      if (reasoning !== undefined) options.set(ReasoningField, reasoning);
      const stream = scope.get(ModelService).stream({
        sessionId: this.sessionId,
        usageSource: SessionTitleUsageSource.create(),
        messages: [
          SystemMessage.create({
            content: [TextBlock.create({ text: SYSTEM_PROMPT })],
          }),
          UserMessage.create({
            content: [TextBlock.create({ text: input.slice(0, MAX_INPUT_CHARS) })],
          }),
        ],
        tools: [],
        options,
        signal,
      });

      // Provider streams are lazy; result() only settles once the stream is consumed.
      for await (const _chunk of stream) {
      }
      const response = await stream.result();
      if (
        signal.aborted ||
        response.error !== undefined ||
        this.digestStore?.digests.get(this.sessionId)?.get(sessionTitleField) !== fallback
      ) {
        return;
      }

      const cleaned = cleanGeneratedTitle(extractText(response.message.content));
      if (cleaned) this.applyTitle(cleaned, "generated");
    } catch {}
  }
}

function resolveTitleMaxTokens(model: LlmModelInfo): number {
  const supported = model.get(ReasoningCapabilityField)?.supported;
  const hasReasoning =
    supported === true || (Array.isArray(supported) && supported.length > 0);
  const budget = hasReasoning ? MAX_REASONING_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS;
  const modelLimit = model.get(ModelMaxTokensField);
  return modelLimit !== undefined && modelLimit > 0 ? Math.min(budget, modelLimit) : budget;
}

function extractInputText(input: string | readonly ContentBlock[]): string {
  if (typeof input === "string") return input;
  return input
    .filter((block): block is TextBlock => block instanceof TextBlock)
    .map((block) => block.text)
    .join(" ");
}

function normalizeInput(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function buildFallbackTitle(normalized: string): string {
  if (!normalized) return "Review attachments";
  if (normalized.length <= FALLBACK_MAX_CHARS) return normalized;
  return `${normalized.slice(0, FALLBACK_MAX_CHARS)}...`;
}

function cleanGeneratedTitle(raw: string): string | undefined {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return undefined;

  const cleaned = firstLine
    .replace(/^#+\s*/, "")
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
    .replace(/[.?!。？！]+$/g, "")
    .trim();

  if (!cleaned) return undefined;
  if (cleaned.length <= MAX_TITLE_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_TITLE_CHARS)}...`;
}
