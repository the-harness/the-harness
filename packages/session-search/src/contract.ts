import { brandedSchema } from "@harness/brand/zod";
import type { MessageId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStreamContract, stream } from "@harness/stream";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";
import type {
  FailuresPage,
  FileHistoryPage,
  FindSessionsPage,
  MessageContextResult,
  RawMessageResult,
  SearchOverviewResult,
  SearchSessionHitsPage,
  SearchSessionsEvent,
  SearchSessionsPage,
  SessionMessagesPage,
  SessionSearchConfig,
} from "./types.ts";

export const SearchLayerSchema = z.enum([
  "title",
  "user",
  "assistant",
  "tool_call",
  "tool_result",
  "reasoning",
]);

export const SearchMessageTypeSchema = z.enum([
  "user",
  "assistant",
  "tool_call",
  "tool_result",
  "reasoning",
]);

export const SearchScopeSchema = z.object({
  workspaceId: brandedSchema<WorkspaceId>(z.string()).optional(),
  workspaceIds: z.array(brandedSchema<WorkspaceId>(z.string())).optional(),
  cwd: z.string().optional(),
  sessionIds: z.array(brandedSchema<SessionId>(z.string())).optional(),
  excludeSessionIds: z.array(brandedSchema<SessionId>(z.string())).optional(),
  includeSubSessions: z.boolean().optional(),
  origins: z.array(z.string()).optional(),
  excludeOrigins: z.array(z.string()).optional(),
  surface: z.enum(["current", "all"]).optional(),
  after: z.number().optional(),
  before: z.number().optional(),
  toolNames: z.array(z.string()).optional(),
  filePaths: z.array(z.string()).optional(),
  errorsOnly: z.boolean().optional(),
});

export const SearchSortSchema = z.union([
  z.object({
    mode: z.literal("hybrid"),
    qualityWeight: z.number().optional(),
    recencyWeight: z.number().optional(),
    halfLifeDays: z.number().optional(),
  }),
  z.object({ mode: z.literal("recency") }),
  z.object({ mode: z.literal("relevance") }),
]);

export const SearchCursorSchema = z.object({
  layerIndex: z.number().int().nonnegative(),
  innerOffset: z.number().int().nonnegative(),
  generation: z.number(),
});

export const SearchSessionsInputSchema = z.object({
  query: z.string(),
  matchCase: z.boolean().optional(),
  wholeWord: z.boolean().optional(),
  regex: z.boolean().optional(),
  scope: SearchScopeSchema.optional(),
  layers: z.array(SearchLayerSchema).optional(),
  excludeLayers: z.array(SearchLayerSchema).optional(),
  sort: SearchSortSchema.optional(),
  limit: z.number().int().positive().max(200).optional(),
  maxHitsPerSession: z.number().int().positive().max(20).optional(),
  contextLimit: z.number().int().min(0).max(6).optional(),
  fallback: z.enum(["none", "or"]).optional(),
});

export const SearchSessionsPageInputSchema = SearchSessionsInputSchema.extend({
  cursor: SearchCursorSchema.optional(),
});

export const SearchSessionHitsInputSchema = z.object({
  sessionId: brandedSchema<SessionId>(z.string()),
  query: z.string(),
  matchCase: z.boolean().optional(),
  wholeWord: z.boolean().optional(),
  regex: z.boolean().optional(),
  layers: z.array(SearchLayerSchema).optional(),
  excludeLayers: z.array(SearchLayerSchema).optional(),
  cursor: z.number().optional(),
  direction: z.enum(["desc", "asc"]).optional(),
  limit: z.number().int().positive().max(200).optional(),
});

export const SessionSearchStreamContract = defineStreamContract("session-search", {
  search: stream.channel(SearchSessionsInputSchema, z.custom<SearchSessionsEvent>()),
});

export const LayerIndexConfigSchema = z.object({
  enabled: z.boolean().optional(),
  maxChars: z.number().int().nonnegative().max(200_000).optional(),
});

export const UpdateSessionSearchConfigInputSchema = z.object({
  user: LayerIndexConfigSchema.optional(),
  assistant: LayerIndexConfigSchema.optional(),
  tool_call: LayerIndexConfigSchema.optional(),
  tool_result: LayerIndexConfigSchema.optional(),
  reasoning: LayerIndexConfigSchema.optional(),
});

export const GetOverviewInputSchema = z.object({
  cwd: z.string().optional(),
  limit: z.number().int().positive().max(100).optional(),
  excludeSessionIds: z.array(brandedSchema<SessionId>(z.string())).optional(),
});

export const FindSessionsInputSchema = z.object({
  scope: SearchScopeSchema.optional(),
  sessionIdFragment: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
  cursor: z.number().int().nonnegative().optional(),
});

export const GetMessageContextInputSchema = z.object({
  sessionId: brandedSchema<SessionId>(z.string()),
  messageId: brandedSchema<MessageId>(z.string()).optional(),
  seq: z.number().int().optional(),
  relation: z.enum(["timeline", "parents"]).optional(),
  beforeCount: z.number().int().min(0).max(50).optional(),
  afterCount: z.number().int().min(0).max(50).optional(),
  types: z.array(SearchMessageTypeSchema).optional(),
  surface: z.enum(["current", "all"]).optional(),
});

export const GetSessionMessagesInputSchema = z.object({
  sessionId: brandedSchema<SessionId>(z.string()),
  after: z.number().optional(),
  before: z.number().optional(),
  types: z.array(SearchMessageTypeSchema).optional(),
  surface: z.enum(["current", "all"]).optional(),
  cursor: z.number().optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  limit: z.number().int().positive().max(500).optional(),
});

export const GetRawMessageInputSchema = z.object({
  sessionId: brandedSchema<SessionId>(z.string()),
  messageId: brandedSchema<MessageId>(z.string()),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().positive().max(100_000).optional(),
});

export const GetFileHistoryInputSchema = z.object({
  filePath: z.string(),
  scope: SearchScopeSchema.optional(),
  limit: z.number().int().positive().max(200).optional(),
  cursor: z.number().int().nonnegative().optional(),
});

export const GetFailuresInputSchema = z.object({
  scope: SearchScopeSchema.optional(),
  limit: z.number().int().positive().max(200).optional(),
  cursor: z.number().int().nonnegative().optional(),
  includeNextCount: z.number().int().min(0).max(10).optional(),
});

export const SessionSearchRpcContract = defineRpcContract("session-search", {
  searchPage: rpc.call(SearchSessionsPageInputSchema, z.custom<SearchSessionsPage>()),
  searchSessionHits: rpc.call(SearchSessionHitsInputSchema, z.custom<SearchSessionHitsPage>()),
  getConfig: rpc.call(z.void(), z.custom<SessionSearchConfig>()),
  updateConfig: rpc.call(UpdateSessionSearchConfigInputSchema, z.custom<SessionSearchConfig>()),
  rebuildIndex: rpc.call(z.void(), z.void()),
  getOverview: rpc.call(GetOverviewInputSchema, z.custom<SearchOverviewResult>()),
  findSessions: rpc.call(FindSessionsInputSchema, z.custom<FindSessionsPage>()),
  getMessageContext: rpc.call(GetMessageContextInputSchema, z.custom<MessageContextResult>()),
  getSessionMessages: rpc.call(GetSessionMessagesInputSchema, z.custom<SessionMessagesPage>()),
  getRawMessage: rpc.call(GetRawMessageInputSchema, z.custom<RawMessageResult | null>()),
  getFileHistory: rpc.call(GetFileHistoryInputSchema, z.custom<FileHistoryPage>()),
  getFailures: rpc.call(GetFailuresInputSchema, z.custom<FailuresPage>()),
});
