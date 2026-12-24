import type { MessageId } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

export type SearchMessageType =
  | "user"
  | "assistant"
  | "tool_call"
  | "tool_result"
  | "reasoning";

export type SearchLayer = "title" | SearchMessageType;

export type SearchSurface = "current" | "archived_branch";

export const DEFAULT_SEARCH_LAYERS: readonly SearchLayer[] = [
  "title",
  "user",
  "assistant",
  "tool_call",
  "tool_result",
  "reasoning",
];

export const DEFAULT_EXCLUDED_LAYERS: readonly SearchLayer[] = ["reasoning"];

export interface MatchRange {
  readonly start: number;
  readonly end: number;
}

export type SearchSort =
  | {
      readonly mode: "hybrid";
      readonly qualityWeight?: number;
      readonly recencyWeight?: number;
      readonly halfLifeDays?: number;
    }
  | { readonly mode: "recency" }
  | { readonly mode: "relevance" };

export interface SearchScope {
  readonly workspaceId?: WorkspaceId;
  readonly workspaceIds?: readonly WorkspaceId[];
  readonly cwd?: string;
  readonly sessionIds?: readonly SessionId[];
  readonly excludeSessionIds?: readonly SessionId[];
  readonly includeSubSessions?: boolean;
  readonly origins?: readonly string[];
  readonly excludeOrigins?: readonly string[];
  readonly surface?: "current" | "all";
  readonly after?: number;
  readonly before?: number;
  readonly toolNames?: readonly string[];
  readonly filePaths?: readonly string[];
  readonly errorsOnly?: boolean;
}

export interface SearchMatchOptions {
  readonly matchCase?: boolean;
  readonly wholeWord?: boolean;
  readonly regex?: boolean;
}

export interface SearchSessionsOptions extends SearchMatchOptions {
  readonly query: string;
  readonly scope?: SearchScope;
  readonly layers?: readonly SearchLayer[];
  readonly excludeLayers?: readonly SearchLayer[];
  readonly sort?: SearchSort;
  readonly limit?: number;
  readonly maxHitsPerSession?: number;
  readonly contextLimit?: number;
  readonly fallback?: "none" | "or";
  readonly signal?: AbortSignal;
}

export interface SearchCursor {
  readonly layerIndex: number;
  readonly innerOffset: number;
  readonly generation: number;
}

export interface SearchContextMessage {
  readonly sessionId: SessionId;
  readonly layer: SearchMessageType;
  readonly seq: number;
  readonly batchIndex: number;
  readonly messageId: MessageId;
  readonly timestamp: number;
  readonly snippet: string;
  readonly toolName?: string;
  readonly filePath?: string;
  readonly isError?: boolean;
}

export interface SearchHit {
  readonly sessionId: SessionId;
  readonly layer: SearchLayer;
  readonly seq: number;
  readonly batchIndex: number;
  readonly messageId: MessageId;
  readonly timestamp: number;
  readonly snippet: string;
  readonly matchRanges: readonly MatchRange[];
  readonly score: number;
  readonly source: "persisted" | "live";
  readonly toolName?: string;
  readonly filePath?: string;
  readonly isError?: boolean;
  readonly context?: readonly SearchContextMessage[];
}

export interface SessionSearchMatch {
  readonly sessionId: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly origin?: string;
  readonly title?: string;
  readonly updatedAt: number;
  readonly layer: SearchLayer;
  readonly score: number;
  readonly topHits: readonly SearchHit[];
  readonly hasMoreHits: boolean;
  readonly totalHits?: number;
}

export interface SearchSessionsPage {
  readonly items: readonly SessionSearchMatch[];
  readonly nextCursor: SearchCursor | null;
  readonly hasMore: boolean;
}

export type SearchSessionsEvent =
  | {
      readonly type: "layer";
      readonly layer: SearchLayer;
      readonly items: readonly SessionSearchMatch[];
    }
  | {
      readonly type: "done";
      readonly page: SearchSessionsPage;
    };

export interface SearchSessionHitsOptions extends SearchMatchOptions {
  readonly sessionId: SessionId;
  readonly query: string;
  readonly layers?: readonly SearchLayer[];
  readonly excludeLayers?: readonly SearchLayer[];
  readonly cursor?: number;
  readonly direction?: "desc" | "asc";
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface SearchSessionHitsPage {
  readonly hits: readonly SearchHit[];
  readonly nextCursor: number | null;
  readonly hasMore: boolean;
}

export interface LayerIndexConfig {
  readonly enabled?: boolean;
  readonly maxChars?: number;
}

export type ResolvedLayerConfig = {
  readonly enabled: boolean;
  readonly maxChars: number;
};

export type SessionSearchConfig = Readonly<Record<SearchMessageType, ResolvedLayerConfig>>;

export interface GetOverviewOptions {
  readonly cwd?: string;
  readonly limit?: number;
  readonly excludeSessionIds?: readonly SessionId[];
}

export interface OverviewSessionInfo {
  readonly sessionId: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly origin?: string;
  readonly title?: string;
  readonly updatedAt: number;
}

export interface OverviewWorkspaceInfo {
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly folders: readonly string[];
  readonly sessionCount: number;
  readonly latestUpdatedAt: number;
}

export interface SearchOverviewResult {
  readonly currentWorkspace?: OverviewWorkspaceInfo;
  readonly workspaces: readonly OverviewWorkspaceInfo[];
  readonly recentSessions: readonly OverviewSessionInfo[];
  readonly totals: {
    readonly workspaces: number;
    readonly sessions: number;
    readonly indexedDocs: number;
  };
}

export interface FindSessionsOptions {
  readonly scope?: SearchScope;
  readonly sessionIdFragment?: string;
  readonly limit?: number;
  readonly cursor?: number;
}

export interface FindSessionsPage {
  readonly items: readonly OverviewSessionInfo[];
  readonly nextCursor: number | null;
  readonly hasMore: boolean;
}

export interface GetMessageContextOptions {
  readonly sessionId: SessionId;
  readonly messageId?: MessageId;
  readonly seq?: number;
  readonly relation?: "timeline" | "parents";
  readonly beforeCount?: number;
  readonly afterCount?: number;
  readonly types?: readonly SearchMessageType[];
  readonly surface?: "current" | "all";
}

export interface MessageContextResult {
  readonly anchor: SearchContextMessage | null;
  readonly messages: readonly SearchContextMessage[];
}

export interface GetSessionMessagesOptions {
  readonly sessionId: SessionId;
  readonly after?: number;
  readonly before?: number;
  readonly types?: readonly SearchMessageType[];
  readonly surface?: "current" | "all";
  readonly cursor?: number;
  readonly direction?: "asc" | "desc";
  readonly limit?: number;
}

export interface SessionMessagesPage {
  readonly messages: readonly SearchContextMessage[];
  readonly nextCursor: number | null;
  readonly hasMore: boolean;
}

export interface GetRawMessageOptions {
  readonly sessionId: SessionId;
  readonly messageId: MessageId;
  readonly offset?: number;
  readonly limit?: number;
}

export interface RawMessageResult {
  readonly messageId: MessageId;
  readonly sessionId: SessionId;
  readonly text: string;
  readonly totalLength: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
}

export interface GetFileHistoryOptions {
  readonly filePath: string;
  readonly scope?: SearchScope;
  readonly limit?: number;
  readonly cursor?: number;
}

export interface FileHistoryHit {
  readonly sessionId: SessionId;
  readonly sessionTitle?: string;
  readonly workspaceId: WorkspaceId;
  readonly messageId: MessageId;
  readonly seq: number;
  readonly timestamp: number;
  readonly layer: "tool_call" | "tool_result";
  readonly toolName?: string;
  readonly filePath: string;
  readonly isError?: boolean;
  readonly snippet: string;
}

export interface FileHistoryPage {
  readonly items: readonly FileHistoryHit[];
  readonly nextCursor: number | null;
  readonly hasMore: boolean;
}

export interface GetFailuresOptions {
  readonly scope?: SearchScope;
  readonly limit?: number;
  readonly cursor?: number;
  readonly includeNextCount?: number;
}

export interface FailureHit {
  readonly sessionId: SessionId;
  readonly sessionTitle?: string;
  readonly workspaceId: WorkspaceId;
  readonly messageId: MessageId;
  readonly seq: number;
  readonly timestamp: number;
  readonly toolName?: string;
  readonly filePath?: string;
  readonly snippet: string;
  readonly nextMessages: readonly SearchContextMessage[];
}

export interface FailuresPage {
  readonly items: readonly FailureHit[];
  readonly nextCursor: number | null;
  readonly hasMore: boolean;
}
