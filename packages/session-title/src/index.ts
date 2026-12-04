import { inject, optionalInject } from "@harness/di";
import {
  extractText,
  LlmService,
  TextBlock,
  UserMessage,
  type ContentBlock,
  type LlmModelInfo,
} from "@harness/llm";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionDigest } from "@harness/session-digest/types";
import { SessionDigestStore } from "@harness/session-digest";
import { getCurrentScope, onScopeDispose } from "reactivity";
import { z } from "zod";

const sessionTitleSourceSchema = z.enum(["fallback", "generated", "custom"]);
export type SessionTitleSource = z.infer<typeof sessionTitleSourceSchema>;

export const sessionTitleField = SessionDigest.defineField(
  "core:session-title:title",
  z.string(),
);
export const sessionTitleSourceField = SessionDigest.defineField(
  "core:session-title:source",
  sessionTitleSourceSchema,
);

const FALLBACK_MAX_CHARS = 42;
const MIN_LLM_INPUT_CHARS = 10;
const MAX_INPUT_CHARS = 1200;
const MAX_TITLE_CHARS = 100;
const MAX_OUTPUT_TOKENS = 128;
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
  private readonly catalog = inject(SessionCatalog);
  private readonly llm = inject(LlmService);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly owner = getCurrentScope();
  private readonly generation = new AbortController();
  private readonly sessionId: string;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    onScopeDispose(() => this.generation.abort());
  }

  generateTitle(
    input: string | readonly ContentBlock[],
    options?: { readonly signal?: AbortSignal },
  ): void {
    if (this.generation.signal.aborted) return;
    const summary = this.catalog.get(this.sessionId);
    if (!summary || summary.title !== undefined) return;

    const normalized = normalizeInput(extractInputText(input));
    const fallback = buildFallbackTitle(normalized);
    this.applyTitle(fallback, "fallback");

    if (options?.signal?.aborted || this.generation.signal.aborted) return;
    if (normalized.length < MIN_LLM_INPUT_CHARS) return;

    const model = this.resolveModel(summary.modelId);
    if (model) void this.generateAsync(normalized, model, fallback, options?.signal);
  }

  rename(title: string): void {
    const trimmed = title.trim();
    if (!trimmed || !this.owner?.active) return;
    this.generation.abort();
    this.applyTitle(trimmed, "custom");
  }

  private applyTitle(title: string, source: SessionTitleSource): void {
    this.catalog.rename(this.sessionId, title);
    if (!this.owner?.active || this.catalog.get(this.sessionId)?.title !== title) return;
    const digest = this.digestStore?.get(this.sessionId);
    if (digest) {
      digest.set(sessionTitleField, title);
      digest.set(sessionTitleSourceField, source);
    }
  }

  private resolveModel(modelId?: string): LlmModelInfo | undefined {
    const models = this.llm.models;
    if (modelId) {
      const matched = models.find((m) => m.id === modelId || `${m.provider}/${m.id}` === modelId);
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
      const reasoning = Array.isArray(model.reasoning)
        ? model.reasoning[0]
        : model.reasoning
          ? false
          : undefined;

      const stream = this.llm.stream({
        provider: model.provider,
        model: model.id,
        systemPrompt: SYSTEM_PROMPT,
        messages: [
          UserMessage.create({
            content: [TextBlock.create({ text: input.slice(0, MAX_INPUT_CHARS) })],
          }),
        ],
        tools: [],
        maxTokens: MAX_OUTPUT_TOKENS,
        reasoning,
        signal,
      });

      const response = await stream.result();
      if (signal.aborted || this.catalog.get(this.sessionId)?.title !== fallback) return;

      const cleaned = cleanGeneratedTitle(extractText(response.message.content));
      if (cleaned) this.applyTitle(cleaned, "generated");
    } catch {
      // Keep the fallback title on any LLM or abort error.
    }
  }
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
