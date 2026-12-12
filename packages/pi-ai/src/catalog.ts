import {
  ConfiguredModelSchema,
  ProviderProtocolSchema,
  ReasoningEffortSchema,
  type ConfiguredModel,
  type DiscoverModels,
  type ProviderProtocol,
} from "./contract.ts";

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function tokenLimit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 100_000_000
    ? value : undefined;
}

export function normalizeBaseUrl(value: string): string {
  const url = new URL(value);
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export function requestBaseUrl(protocol: ProviderProtocol, value: string): string {
  const url = new URL(value);
  const path = url.pathname.replace(/\/+$/, "");
  return url.origin + (protocol === "anthropic-messages" ? path.replace(/\/v1$/, "") : path);
}

export function catalogUrlFor({ protocol, baseUrl, catalogUrl }: DiscoverModels): string {
  if (catalogUrl) return catalogUrl;
  return protocol === "anthropic-messages"
    ? `${requestBaseUrl(protocol, baseUrl)}/v1/models`
    : `${normalizeBaseUrl(baseUrl)}/models`;
}

export function toConfiguredModel(value: unknown): ConfiguredModel | undefined {
  const row = object(value);
  const methods = row["supportedGenerationMethods"];
  if (Array.isArray(methods) && !methods.includes("generateContent")) return undefined;

  const architecture = object(row["architecture"]);
  const output = row["output_modalities"] ?? architecture["output_modalities"];
  if (Array.isArray(output) && !output.includes("text")) return undefined;

  const isGeminiEntry = typeof row["id"] !== "string" && typeof row["name"] === "string" && row["name"].startsWith("models/");
  const id = isGeminiEntry ? (row["name"] as string).slice("models/".length) : row["id"];
  const rawName = isGeminiEntry ? row["displayName"] : row["name"];

  const input = row["input_modalities"] ?? architecture["input_modalities"];
  const supportedParams = Array.isArray(row["supported_parameters"]) ? row["supported_parameters"] : undefined;
  const capabilities = object(row["capabilities"]);
  const tools = row["tool_calls"];
  const thinking = object(row["thinking"])["supported_types"];
  const effort = object(row["effort"]);
  const levels = effort["supported_levels"];
  const efforts = Array.isArray(levels) ? [...new Set(levels.flatMap((item: unknown) => {
    const level = ReasoningEffortSchema.safeParse(item);
    return level.success ? [level.data] : [];
  }))] : [];
  if (efforts.length && Array.isArray(thinking) && thinking.includes("disabled") && !efforts.includes("off")) {
    efforts.unshift("off");
  }
  const defaultEffort = ReasoningEffortSchema.safeParse(effort["default_level"]).data;
  const protocolOverride = ProviderProtocolSchema.safeParse(row["protocol"] ?? row["api"]).data;
  const topProvider = object(row["top_provider"]);
  const limits = object(row["limits"]);
  const contextWindow = tokenLimit(row["context_window"]) ??
    tokenLimit(row["context_length"]) ??
    tokenLimit(row["inputTokenLimit"]) ??
    tokenLimit(limits["context"]) ??
    32_768;
  const maxOutput = tokenLimit(row["max_output_tokens"]) ??
    tokenLimit(row["max_completion_tokens"]) ??
    tokenLimit(topProvider["max_completion_tokens"]) ??
    tokenLimit(row["outputTokenLimit"]) ??
    tokenLimit(limits["output"]) ??
    4096;
  const reasoning = Array.isArray(thinking)
    ? thinking.includes("enabled")
    : efforts.length > 0 || row["thinking"] === true || Boolean(supportedParams?.includes("reasoning"));
  const apiCapabilities = object(row["api_capabilities"]);
  const messagesCap = object(apiCapabilities["anthropic_messages"]);
  const systemPromptUpdate = messagesCap["system_prompt_update"] === "in-history"
    ? "in-history"
    : messagesCap["system_prompt_update"] === "leading-only"
      ? "leading-only"
      : undefined;
  const toolUpdate = messagesCap["tool_update"] === "in-history"
    ? "in-history"
    : messagesCap["tool_update"] === "addition-only"
      ? "addition-only"
      : undefined;

  return ConfiguredModelSchema.safeParse({
    id,
    name: typeof rawName === "string" ? rawName.slice(0, 200) : "",
    protocolOverride,
    contextWindow,
    maxTokens: Math.min(contextWindow, maxOutput),
    vision: (Array.isArray(input) && input.includes("image")) || capabilities["vision"] === true,
    supportsToolCalls: typeof tools === "boolean"
      ? tools
      : supportedParams ? supportedParams.includes("tools") : undefined,
    systemPromptUpdate,
    toolUpdate,
    reasoning,
    efforts: efforts.length ? efforts : undefined,
    defaultEffort: defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : undefined,
  }).data;
}
