import { ModelToolUpdateField } from "@harness/llm-tool-update";
import {
  ImageModality,
  LlmModelInfo,
  ModelContextWindowField,
  ModelInputModalitiesField,
  ModelMaxTokensField,
  ModelOutputModalitiesField,
  ModelSupportsToolCallsField,
  PdfModality,
  TextModality,
  type Modality,
} from "@harness/model";
import { ModelSystemPromptUpdateField } from "@harness/llm-system-prompt";
import { ReasoningCapabilityField } from "@harness/model-selection";

export const DEEPSEEK_DEFAULT_BASE_URL = "https://api.deepseek.com";
export const DEEPSEEK_DEFAULT_CONTEXT_WINDOW = 1_048_576;
export const DEEPSEEK_DEFAULT_MAX_TOKENS = 256_000;

export interface DeepSeekModelConfig {
  readonly id: string;
  readonly name?: string;
  readonly reasoning?: boolean | readonly string[];
  readonly defaultReasoning?: boolean | string;
  readonly supportsReasoningEffort?: boolean;
  readonly supportsToolCalls?: boolean;
  readonly inputModalities?: readonly Modality[];
  readonly outputModalities?: readonly Modality[];
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly systemPromptUpdate?: "in-history" | "leading-only";
  readonly toolUpdate?: "in-history" | "addition-only";
}

export function deepseekOrigin(baseUrl: string = DEEPSEEK_DEFAULT_BASE_URL): string {
  return new URL(baseUrl).origin;
}

export function deepseekMessagesRoot(baseUrl: string = DEEPSEEK_DEFAULT_BASE_URL): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  const pathname = new URL(trimmed).pathname;
  if (pathname.endsWith("/anthropic/v1")) {
    return trimmed;
  }
  if (pathname.endsWith("/anthropic")) {
    return `${trimmed}/v1`;
  }
  if (pathname.endsWith("/v1")) {
    return trimmed;
  }
  return `${trimmed}/anthropic/v1`;
}

export const DEEPSEEK_DEFAULT_MODELS: readonly DeepSeekModelConfig[] = [
  {
    id: "deepseek-flash",
    supportsToolCalls: true,
    name: "DeepSeek-V4.1-Flash",
    systemPromptUpdate: "in-history",
    toolUpdate: "addition-only",
    contextWindow: DEEPSEEK_DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEEPSEEK_DEFAULT_MAX_TOKENS,
    reasoning: ["off", "low", "high", "max"],
    defaultReasoning: "high",
    supportsReasoningEffort: true,
    inputModalities: [TextModality.create(), ImageModality.create(), PdfModality.create()],
    outputModalities: [TextModality.create()],
  },
  {
    id: "deepseek-v4-pro",
    supportsToolCalls: true,
    name: "DeepSeek-V4-Pro",
    systemPromptUpdate: "leading-only",
    toolUpdate: "addition-only",
    contextWindow: DEEPSEEK_DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEEPSEEK_DEFAULT_MAX_TOKENS,
    reasoning: ["off", "low", "high", "max"],
    defaultReasoning: "high",
    supportsReasoningEffort: true,
    inputModalities: [TextModality.create()],
    outputModalities: [TextModality.create()],
  },
];

export function toDeepSeekModelInfo(
  providerId: string,
  config: DeepSeekModelConfig,
): LlmModelInfo | undefined {
  const { reasoning, inputModalities, outputModalities, contextWindow, maxTokens } = config;
  if (
    reasoning === undefined || inputModalities === undefined || outputModalities === undefined ||
    contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0 ||
    maxTokens === undefined || !Number.isFinite(maxTokens) || maxTokens <= 0
  ) return undefined;
  const info = LlmModelInfo.create({
    id: config.id,
    provider: providerId,
    name: config.name ?? config.id,
  })
    .set(ModelInputModalitiesField, inputModalities)
    .set(ModelOutputModalitiesField, outputModalities)
    .set(ModelContextWindowField, contextWindow)
    .set(ModelMaxTokensField, maxTokens)
    .set(ReasoningCapabilityField, {
      supported: reasoning,
      default: config.defaultReasoning,
    });
  if (config.supportsToolCalls !== undefined) info.set(ModelSupportsToolCallsField, config.supportsToolCalls);
  if (config.systemPromptUpdate !== undefined) info.set(ModelSystemPromptUpdateField, config.systemPromptUpdate);
  if (config.toolUpdate !== undefined) info.set(ModelToolUpdateField, config.toolUpdate);
  return info;
}

export function mergeDeepSeekModels(
  discovered: readonly DeepSeekModelConfig[],
  configured: readonly DeepSeekModelConfig[],
): readonly DeepSeekModelConfig[] {
  if (discovered.length === 0) return configured;
  if (configured.length === 0) return discovered;

  const byId = new Map<string, DeepSeekModelConfig>();
  for (const item of configured) {
    byId.set(item.id, item);
  }

  const seen = new Set<string>();
  const out: DeepSeekModelConfig[] = [];
  for (const remote of discovered) {
    seen.add(remote.id);
    const local = byId.get(remote.id);
    if (local === undefined) {
      out.push(remote);
    } else {
      out.push({ ...remote, ...local });
    }
  }
  for (const local of configured) {
    if (!seen.has(local.id)) {
      out.push(local);
    }
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readStrings(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item) => readString(item) !== undefined)
    ? value
    : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseDeepSeekModalities(raw: unknown): readonly Modality[] | undefined {
  const values = readStrings(raw);
  if (values === undefined) return undefined;
  const out: Modality[] = [];
  for (const item of values) {
    if (item === "text") out.push(TextModality.create());
    else if (item === "image") out.push(ImageModality.create());
    else if (item === "pdf") out.push(PdfModality.create());
    else return undefined;
  }
  return out;
}

export function toDeepSeekModelConfigs(
  catalog: readonly unknown[],
  modelIds: readonly string[],
): readonly DeepSeekModelConfig[] {
  const allowedIds = new Set(modelIds);
  const models: DeepSeekModelConfig[] = [];
  for (const row of catalog) {
    if (!isRecord(row)) continue;
    const id = readString(row["id"]);
    if (id === undefined || !allowedIds.has(id)) continue;
    const capabilities = isRecord(row["api_capabilities"]) ? row["api_capabilities"] : undefined;
    const capability = capabilities?.["anthropic_messages"];
    const messagesCap = isRecord(capability) ? capability : undefined;
    const thinking = isRecord(row["thinking"]) ? row["thinking"] : undefined;
    const effort = isRecord(row["effort"]) ? row["effort"] : undefined;
    const types = readStrings(thinking?.["supported_types"]);
    const levels = readStrings(effort?.["supported_levels"]);
    const canThink = types?.includes("enabled");
    const canDisable = types?.includes("disabled");
    const reasoning = canThink === false
      ? canDisable ? false : undefined
      : levels !== undefined && levels.length > 0
        ? [...new Set([...(canDisable ? ["off"] : []), ...levels])]
        : canThink && canDisable ? true : undefined;

    models.push({
      id,
      ...(typeof row["tool_calls"] === "boolean" ? { supportsToolCalls: row["tool_calls"] } : {}),
      ...("name" in row ? { name: readString(row["name"]) } : {}),
      ...("context_window" in row ? { contextWindow: readPositiveNumber(row["context_window"]) } : {}),
      ...("max_output_tokens" in row ? { maxTokens: readPositiveNumber(row["max_output_tokens"]) } : {}),
      ...("input_modalities" in row ? { inputModalities: parseDeepSeekModalities(row["input_modalities"]) } : {}),
      ...("output_modalities" in row ? { outputModalities: parseDeepSeekModalities(row["output_modalities"]) } : {}),
      ...("thinking" in row || "effort" in row ? {
        reasoning,
        supportsReasoningEffort: levels === undefined ? undefined : levels.length > 0,
        defaultReasoning: readString(effort?.["default_level"]),
      } : {}),
      ...("api_capabilities" in row ? {
        systemPromptUpdate: messagesCap?.["system_prompt_update"] === "in-history"
          ? "in-history" : messagesCap?.["system_prompt_update"] === "leading-only"
            ? "leading-only" : undefined,
        toolUpdate: messagesCap?.["tool_update"] === "in-history"
          ? "in-history" : messagesCap?.["tool_update"] === "addition-only"
            ? "addition-only" : undefined,
      } : {}),
    });
  }
  return models;
}
