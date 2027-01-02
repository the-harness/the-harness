import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject, optionalInject } from "@harness/di";
import type { MessageId } from "@harness/llm";
import { type PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import type { SessionId } from "@harness/session-manager/types";
import { SessionRuntime } from "@harness/session-runtime";
import skillContent from "./SKILL.md?raw";
import { SessionSearchService } from "./service.ts";
import type { SearchContextMessage } from "./types.ts";

const HISTORY_SEARCH_DECLARATIONS = `// Read the \`history-search\` skill via SkillFs before using HistorySearch.
declare const HistorySearch: ...;`;

const SEARCH_KEYS = new Set(["sessionId", "cwd", "after", "before", "contextLimit", "limit"]);
const MESSAGES_KEYS = new Set([
  "sessionId",
  "around",
  "relation",
  "beforeCount",
  "afterCount",
  "after",
  "before",
  "cursor",
  "limit",
]);
const RAW_KEYS = new Set(["sessionId", "offset", "limit"]);

function assertOptions(
  opts: unknown,
  allowedKeys: ReadonlySet<string>,
  fnName: string,
): Record<string, unknown> {
  if (opts === undefined) return {};
  if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
    throw new TypeError(`${fnName}: options must be a plain object`);
  }
  const record = opts as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new TypeError(`${fnName}: unknown option "${key}"`);
    }
  }
  return record;
}

function assertIntRange(
  value: unknown,
  min: number,
  max: number,
  name: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new TypeError(`${name} must be an integer`);
  }
  if (value < min || value > max) {
    throw new RangeError(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function toPtcMessage(m: SearchContextMessage) {
  return {
    messageId: m.messageId,
    role: m.layer,
    timestamp: m.timestamp,
    text: m.snippet,
  };
}

export const useHistorySearchPtcNamespace = defineSetup(() => {
  const service = inject(SessionSearchService);
  const currentSessionId = optionalInject(SessionRuntime)?.id;
  optionalInject(BuiltinSkillsService)?.useSkill("history-search", { "SKILL.md": skillContent });

  async function syncIfNeeded(targetSessionId?: SessionId): Promise<void> {
    if (!currentSessionId) return;
    if (targetSessionId === undefined || targetSessionId === currentSessionId) {
      await service.syncSession(currentSessionId);
    }
  }

  usePtcNamespace({
    name: "HistorySearch",
    description:
      "Search and inspect message history across current or prior sessions (search, messages, raw)",
    declarations: HISTORY_SEARCH_DECLARATIONS,
    create(ctx: PtcExecutionContext) {
      return {
        search: async (
          query: string,
          opts?: {
            sessionId?: SessionId;
            cwd?: string;
            after?: number;
            before?: number;
            contextLimit?: number;
            limit?: number;
          },
        ) => {
          if (typeof query !== "string") {
            throw new TypeError("HistorySearch.search: query must be a string");
          }
          assertOptions(opts, SEARCH_KEYS, "HistorySearch.search");
          const contextLimit = assertIntRange(opts?.contextLimit, 0, 6, "contextLimit") ?? 2;
          const limit = assertIntRange(opts?.limit, 1, 100, "limit") ?? 20;
          await syncIfNeeded(opts?.sessionId);

          const page = await service.searchSessionsPage({
            query,
            scope: {
              sessionIds: opts?.sessionId ? [opts.sessionId] : undefined,
              cwd: opts?.cwd,
              after: opts?.after,
              before: opts?.before,
            },
            contextLimit,
            limit,
            signal: ctx.signal,
          });

          const hits: Array<{
            sessionId: SessionId;
            isCurrent?: true;
            messageId: MessageId;
            role: string;
            timestamp: number;
            text: string;
            context: Array<{ messageId: MessageId; role: string; text: string }>;
          }> = [];

          for (const item of page.items) {
            for (const hit of item.topHits) {
              hits.push({
                sessionId: hit.sessionId,
                ...(hit.sessionId === currentSessionId ? { isCurrent: true as const } : {}),
                messageId: hit.messageId,
                role: hit.layer,
                timestamp: hit.timestamp,
                text: hit.snippet,
                context: (hit.context ?? []).map((c) => ({
                  messageId: c.messageId,
                  role: c.layer,
                  text: c.snippet,
                })),
              });
              if (hits.length >= limit) return hits;
            }
          }
          return hits;
        },

        messages: async (opts?: {
          sessionId?: SessionId;
          around?: MessageId;
          relation?: "timeline" | "parents";
          beforeCount?: number;
          afterCount?: number;
          after?: number;
          before?: number;
          cursor?: number;
          limit?: number;
        }) => {
          assertOptions(opts, MESSAGES_KEYS, "HistorySearch.messages");
          const targetSessionId = opts?.sessionId ?? currentSessionId;
          if (!targetSessionId) {
            throw new Error(
              "HistorySearch.messages: sessionId is required when not inside a session",
            );
          }

          if (opts?.around !== undefined) {
            const beforeCount = assertIntRange(opts.beforeCount, 0, 50, "beforeCount") ?? 5;
            const afterCount = assertIntRange(opts.afterCount, 0, 50, "afterCount") ?? 5;
            if (
              opts.relation !== undefined &&
              opts.relation !== "timeline" &&
              opts.relation !== "parents"
            ) {
              throw new TypeError(
                'HistorySearch.messages: relation must be "timeline" or "parents"',
              );
            }
            await syncIfNeeded(targetSessionId);
            const res = await service.getMessageContext({
              sessionId: targetSessionId,
              messageId: opts.around,
              relation: opts.relation,
              beforeCount,
              afterCount,
            });
            return {
              messages: res.messages.map(toPtcMessage),
              nextCursor: null,
              hasMore: false,
            };
          }

          const limit = assertIntRange(opts?.limit, 1, 200, "limit") ?? 20;
          await syncIfNeeded(targetSessionId);
          const page = await service.getSessionMessages({
            sessionId: targetSessionId,
            after: opts?.after,
            before: opts?.before,
            cursor: opts?.cursor,
            direction: "desc",
            limit,
          });
          return {
            messages: page.messages.map(toPtcMessage),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          };
        },

        raw: async (
          messageId: MessageId,
          opts?: {
            sessionId?: SessionId;
            offset?: number;
            limit?: number;
          },
        ) => {
          if (typeof messageId !== "string" || !messageId) {
            throw new TypeError("HistorySearch.raw: messageId must be a non-empty string");
          }
          assertOptions(opts, RAW_KEYS, "HistorySearch.raw");
          const targetSessionId = opts?.sessionId ?? currentSessionId;
          if (!targetSessionId) {
            throw new Error("HistorySearch.raw: sessionId is required when not inside a session");
          }
          const offset = assertIntRange(opts?.offset, 0, Number.MAX_SAFE_INTEGER, "offset") ?? 0;
          const limit = assertIntRange(opts?.limit, 1, 100_000, "limit") ?? 10_000;
          await syncIfNeeded(targetSessionId);
          const res = await service.getRawMessage({
            sessionId: targetSessionId,
            messageId,
            offset,
            limit,
          });
          if (!res) return null;
          return {
            text: res.text,
            totalLength: res.totalLength,
            offset: res.offset,
            hasMore: res.hasMore,
          };
        },
      };
    },
  });
});
