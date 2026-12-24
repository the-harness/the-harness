import { useAccessGuard, useRequestAccess, type RequestAccess } from "@harness/access";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { SessionManager, type SessionId } from "@harness/session-manager";
import {
  SessionAccessResource,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StreamServerService } from "@harness/stream";
import { onScopeDispose, watch } from "reactivity";
import {
  FindSessionsInputSchema,
  GetFailuresInputSchema,
  GetFileHistoryInputSchema,
  GetMessageContextInputSchema,
  GetOverviewInputSchema,
  GetRawMessageInputSchema,
  GetSessionMessagesInputSchema,
  SearchSessionHitsInputSchema,
  SearchSessionsInputSchema,
  SearchSessionsPageInputSchema,
  SessionSearchRpcContract,
  SessionSearchStreamContract,
  UpdateSessionSearchConfigInputSchema,
} from "./contract.ts";
import { SessionSearchService } from "./service.ts";
import type { SearchScope } from "./types.ts";

function canReadSession(access: RequestAccess, sessionId: SessionId): boolean {
  return access.can(SessionReadCapability.create(), SessionAccessResource.create({ sessionId }));
}

function redactMatchParent<T extends { readonly parentId?: SessionId }>(
  access: RequestAccess,
  item: T,
): T {
  if (item.parentId === undefined || canReadSession(access, item.parentId)) {
    return item;
  }
  const { parentId: _, ...rest } = item;
  return rest as T;
}

async function resolveScopedSearchScope(
  access: RequestAccess,
  scope: SearchScope | undefined,
  sessions: SessionManager | undefined,
  archive: SessionArchiveService | undefined,
  digests: SessionDigestStore | undefined,
): Promise<{ readonly allowed: boolean; readonly scope: SearchScope | undefined }> {
  if (access.can(SessionReadCapability.create())) {
    return { allowed: true, scope };
  }
  await archive?.refresh();
  const candidates = new Set<SessionId>();
  if (sessions) {
    for (const id of sessions.sessions.keys()) candidates.add(id);
  }
  if (archive) {
    for (const item of archive.host.items) candidates.add(item.id);
  }
  if (digests) {
    for (const id of digests.digests.keys()) candidates.add(id);
  }
  const readable: SessionId[] = [];
  for (const id of candidates) {
    if (canReadSession(access, id)) readable.push(id);
  }
  const intersected =
    scope?.sessionIds !== undefined
      ? scope.sessionIds.filter((id) => readable.includes(id))
      : readable;
  if (intersected.length === 0) {
    return { allowed: false, scope };
  }
  return {
    allowed: true,
    scope: {
      ...scope,
      sessionIds: intersected,
    },
  };
}

export const useSessionSearchRemoveHook = defineSetup(() => {
  const search = inject(SessionSearchService);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    search.removeSession(id);
    next();
  });
});

export const useSessionSearchIndexHook = defineSetup(() => {
  const search = inject(SessionSearchService);
  const manager = optionalInject(SessionManager);
  if (!manager) return;
  const seen = new Set(
    [...manager.sessions.values()].filter((s) => !s.draft).map((s) => s.id),
  );
  watch(
    () => [...manager.sessions.values()].filter((s) => !s.draft).map((s) => s.id),
    (ids) => {
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        search.scheduleIndex(id);
      }
    },
  );
});

export const useSessionSearchBatchHook = defineSetup(() => {
  const search = inject(SessionSearchService);
  const id = inject(SessionDigestService).id;
  const context = inject(Context);
  watch(
    () => context.head,
    (_next, previous) => {
      if (previous !== undefined) {
        search.scheduleIndex(id);
      }
    },
    { flush: "sync" },
  );
});

export const useSessionSearchSyncOnStart = defineSetup(() => {
  const search = inject(SessionSearchService);
  const controller = new AbortController();
  const timer = setTimeout(() => {
    void search.syncAll({ signal: controller.signal }).catch((error) => {
      if (!controller.signal.aborted) console.error(error);
    });
  }, 2_000);
  timer.unref?.();
  onScopeDispose(() => {
    clearTimeout(timer);
    controller.abort();
  });
});

export const useSessionSearchRpcHandlers = defineSetup(() => {
  const search = inject(SessionSearchService);
  const sessions = optionalInject(SessionManager);
  const archive = optionalInject(SessionArchiveService);
  const digests = optionalInject(SessionDigestStore);
  const requestAccess = useRequestAccess();
  const { endpoints } = SessionSearchRpcContract;

  useAccessGuard([endpoints.getOverview.route, endpoints.getConfig.route], (a) =>
    a.can(SessionReadCapability.create()),
  );
  useAccessGuard(
    [
      endpoints.searchPage.route,
      endpoints.findSessions.route,
      endpoints.getFileHistory.route,
      endpoints.getFailures.route,
      endpoints.searchSessionHits.route,
      endpoints.getMessageContext.route,
      endpoints.getSessionMessages.route,
      endpoints.getRawMessage.route,
    ],
    () => true,
  );

  inject(RpcServerService).useHandlers(SessionSearchRpcContract, {
    searchPage: async (input, ctx) => {
      const parsed = SearchSessionsPageInputSchema.parse(input);
      const access = requestAccess(ctx.meta);
      const scoped = await resolveScopedSearchScope(access, parsed.scope, sessions, archive, digests);
      if (!scoped.allowed) {
        return { items: [], nextCursor: null, hasMore: false, totalMatchedSessions: 0 };
      }
      const page = await search.searchSessionsPage({ ...parsed, scope: scoped.scope });
      return {
        ...page,
        items: page.items.map((item) => redactMatchParent(access, item)),
      };
    },
    searchSessionHits: (input, ctx) => {
      const parsed = SearchSessionHitsInputSchema.parse(input);
      requestAccess(ctx.meta).assert(
        SessionReadCapability.create(),
        SessionAccessResource.create({ sessionId: parsed.sessionId }),
      );
      return search.searchSessionHits(parsed);
    },
    getConfig: () => search.getConfig(),
    updateConfig: (input) =>
      search.updateConfig(UpdateSessionSearchConfigInputSchema.parse(input)),
    rebuildIndex: () => search.rebuildIndex(),
    getOverview: (input) => search.getOverview(GetOverviewInputSchema.parse(input)),
    findSessions: async (input, ctx) => {
      const parsed = FindSessionsInputSchema.parse(input);
      const access = requestAccess(ctx.meta);
      const scoped = await resolveScopedSearchScope(access, parsed.scope, sessions, archive, digests);
      if (!scoped.allowed) {
        return { items: [], nextCursor: null, hasMore: false };
      }
      const page = await search.findSessions({ ...parsed, scope: scoped.scope });
      return {
        ...page,
        items: page.items.map((item) => redactMatchParent(access, item)),
      };
    },
    getMessageContext: (input, ctx) => {
      const parsed = GetMessageContextInputSchema.parse(input);
      requestAccess(ctx.meta).assert(
        SessionReadCapability.create(),
        SessionAccessResource.create({ sessionId: parsed.sessionId }),
      );
      return search.getMessageContext(parsed);
    },
    getSessionMessages: (input, ctx) => {
      const parsed = GetSessionMessagesInputSchema.parse(input);
      requestAccess(ctx.meta).assert(
        SessionReadCapability.create(),
        SessionAccessResource.create({ sessionId: parsed.sessionId }),
      );
      return search.getSessionMessages(parsed);
    },
    getRawMessage: (input, ctx) => {
      const parsed = GetRawMessageInputSchema.parse(input);
      requestAccess(ctx.meta).assert(
        SessionReadCapability.create(),
        SessionAccessResource.create({ sessionId: parsed.sessionId }),
      );
      return search.getRawMessage(parsed);
    },
    getFileHistory: async (input, ctx) => {
      const parsed = GetFileHistoryInputSchema.parse(input);
      const access = requestAccess(ctx.meta);
      const scoped = await resolveScopedSearchScope(access, parsed.scope, sessions, archive, digests);
      if (!scoped.allowed) {
        return { items: [], nextCursor: null, hasMore: false };
      }
      return search.getFileHistory({ ...parsed, scope: scoped.scope });
    },
    getFailures: async (input, ctx) => {
      const parsed = GetFailuresInputSchema.parse(input);
      const access = requestAccess(ctx.meta);
      const scoped = await resolveScopedSearchScope(access, parsed.scope, sessions, archive, digests);
      if (!scoped.allowed) {
        return { items: [], nextCursor: null, hasMore: false };
      }
      return search.getFailures({ ...parsed, scope: scoped.scope });
    },
  });
});

export const useSessionSearchStreamHandlers = defineSetup(() => {
  const search = inject(SessionSearchService);
  const sessions = optionalInject(SessionManager);
  const archive = optionalInject(SessionArchiveService);
  const digests = optionalInject(SessionDigestStore);
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionSearchStreamContract.endpoints.search.route, () => true);
  inject(StreamServerService).useHandlers(SessionSearchStreamContract, {
    search: async function* (input, { signal, meta }) {
      const parsed = SearchSessionsInputSchema.parse(input);
      const access = requestAccess(meta);
      const scoped = await resolveScopedSearchScope(access, parsed.scope, sessions, archive, digests);
      if (!scoped.allowed) {
        yield { type: "done", totalSessions: 0, totalHits: 0 };
        return;
      }
      try {
        for await (const event of search.searchSessions({ ...parsed, scope: scoped.scope, signal })) {
          if (event.type === "match") {
            yield { ...event, match: redactMatchParent(access, event.match) };
          } else {
            yield event;
          }
        }
      } catch (error) {
        if (signal?.aborted) return;
        throw error;
      }
    },
  });
});
