import { brand } from "@harness/brand";
import {
  CacheReadTokensField,
  CacheWriteTokensField,
  InputTokensField,
  LlmUsage,
  OutputTokensField,
  ReasoningTokensField,
  type MessageId,
} from "@harness/llm";
import {
  ModelUsageSource,
  UnknownModelUsageSource,
  type ModelId,
  type ModelProviderId,
} from "@harness/model";
import type { UsageCost } from "@harness/model-pricing";
import type { SessionId } from "@harness/session-manager/types";
import type { SerializedVariant } from "@harness/variants";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import type { SQLInputValue } from "node:sqlite";
import type { TokenUsageRecord, TokenUsageRecordStatus } from "./types.ts";

export interface TokenUsageRow {
  readonly id: string;
  readonly session_id: string | null;
  readonly parent_session_id: string | null;
  readonly root_session_id: string | null;
  readonly workspace_id: string | null;
  readonly message_id: string | null;
  readonly source_type: string;
  readonly source_path: string;
  readonly source_json: string;
  readonly provider_id: string;
  readonly model_id: string;
  readonly served_model_id: string | null;
  readonly status: string;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cache_read_tokens: number | null;
  readonly cache_write_tokens: number | null;
  readonly reasoning_tokens: number | null;
  readonly usage_json: string;
  readonly cost_amount: number | null;
  readonly cost_currency: string | null;
  readonly cost_json: string | null;
  readonly created_at: number;
}

export const INSERT_RECORD_SQL = `
INSERT OR IGNORE INTO token_usage_records (
  id,
  session_id,
  parent_session_id,
  root_session_id,
  workspace_id,
  message_id,
  source_type,
  source_path,
  source_json,
  provider_id,
  model_id,
  served_model_id,
  status,
  input_tokens,
  output_tokens,
  cache_read_tokens,
  cache_write_tokens,
  reasoning_tokens,
  usage_json,
  cost_amount,
  cost_currency,
  cost_json,
  created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const UNKNOWN_SOURCE_TYPE = "core:model:unknown-usage-source";
const UNKNOWN_SOURCE_PATH = "core:model:usage-source/core:model:unknown-usage-source";

export function resolveSourceType(source: ModelUsageSource): string {
  return ModelUsageSource.getVariantChain(source).at(-1) ?? UNKNOWN_SOURCE_TYPE;
}

export function resolveSourcePath(source: ModelUsageSource): string {
  const chain = ModelUsageSource.getVariantChain(source);
  return chain.length > 0 ? chain.join("/") : UNKNOWN_SOURCE_PATH;
}

export function serializeRecordParams(record: TokenUsageRecord): SQLInputValue[] {
  const sourceJson = JSON.stringify(ModelUsageSource.serialize(record.source));
  const usageJson = JSON.stringify(LlmUsage.serialize(record.usage));
  const costJson = record.cost !== undefined ? JSON.stringify(record.cost) : null;

  return [
    record.id,
    record.sessionId ?? null,
    record.parentSessionId ?? null,
    record.rootSessionId ?? null,
    record.workspaceId ?? null,
    record.messageId ?? null,
    record.sourceType,
    record.sourcePath,
    sourceJson,
    record.providerId,
    record.modelId,
    record.servedModelId ?? null,
    record.status,
    record.usage.get(InputTokensField) ?? null,
    record.usage.get(OutputTokensField) ?? null,
    record.usage.get(CacheReadTokensField) ?? null,
    record.usage.get(CacheWriteTokensField) ?? null,
    record.usage.get(ReasoningTokensField) ?? null,
    usageJson,
    record.cost?.amount ?? null,
    record.cost?.currency ?? null,
    costJson,
    record.createdAt,
  ];
}

export function deserializeUsageSource(raw: string): ModelUsageSource {
  try {
    const parsed = JSON.parse(raw) as SerializedVariant;
    return ModelUsageSource.deserialize(parsed);
  } catch {
    return UnknownModelUsageSource.create({});
  }
}

export function deserializeCost(raw: string | null): UsageCost | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as UsageCost;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.amount === "number" &&
      typeof parsed.currency === "string"
    ) {
      return parsed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function rowToUsage(row: TokenUsageRow): LlmUsage {
  try {
    const parsed = JSON.parse(row.usage_json) as Record<string, unknown>;
    if (typeof parsed === "object" && parsed !== null) {
      return LlmUsage.deserialize(parsed);
    }
  } catch {
    // Fallback to indexed SQL columns if usage_json cannot be parsed.
  }
  const usage = new LlmUsage();
  if (row.input_tokens !== null) usage.set(InputTokensField, row.input_tokens);
  if (row.output_tokens !== null) usage.set(OutputTokensField, row.output_tokens);
  if (row.cache_read_tokens !== null) usage.set(CacheReadTokensField, row.cache_read_tokens);
  if (row.cache_write_tokens !== null) usage.set(CacheWriteTokensField, row.cache_write_tokens);
  if (row.reasoning_tokens !== null) usage.set(ReasoningTokensField, row.reasoning_tokens);
  return usage;
}

export function rowToRecord(row: TokenUsageRow): TokenUsageRecord {
  const cost = deserializeCost(row.cost_json);
  return {
    id: row.id,
    ...(row.session_id !== null ? { sessionId: brand<SessionId>(row.session_id) } : {}),
    ...(row.parent_session_id !== null
      ? { parentSessionId: brand<SessionId>(row.parent_session_id) }
      : {}),
    ...(row.root_session_id !== null
      ? { rootSessionId: brand<SessionId>(row.root_session_id) }
      : {}),
    ...(row.workspace_id !== null ? { workspaceId: brand<WorkspaceId>(row.workspace_id) } : {}),
    ...(row.message_id !== null ? { messageId: brand<MessageId>(row.message_id) } : {}),
    sourceType: row.source_type,
    sourcePath: row.source_path,
    source: deserializeUsageSource(row.source_json),
    providerId: brand<ModelProviderId>(row.provider_id),
    modelId: brand<ModelId>(row.model_id),
    ...(row.served_model_id !== null ? { servedModelId: row.served_model_id } : {}),
    status: row.status as TokenUsageRecordStatus,
    usage: rowToUsage(row),
    ...(cost !== undefined ? { cost } : {}),
    createdAt: row.created_at,
  };
}
