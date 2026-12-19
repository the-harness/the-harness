import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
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
  inject(RpcServerService).useHandlers(SessionSearchRpcContract, {
    searchPage: (input) =>
      search.searchSessionsPage(SearchSessionsPageInputSchema.parse(input)),
    searchSessionHits: (input) =>
      search.searchSessionHits(SearchSessionHitsInputSchema.parse(input)),
    getConfig: () => search.getConfig(),
    updateConfig: (input) =>
      search.updateConfig(UpdateSessionSearchConfigInputSchema.parse(input)),
    rebuildIndex: () => search.rebuildIndex(),
    getOverview: (input) => search.getOverview(GetOverviewInputSchema.parse(input)),
    findSessions: (input) => search.findSessions(FindSessionsInputSchema.parse(input)),
    getMessageContext: (input) =>
      search.getMessageContext(GetMessageContextInputSchema.parse(input)),
    getSessionMessages: (input) =>
      search.getSessionMessages(GetSessionMessagesInputSchema.parse(input)),
    getRawMessage: (input) => search.getRawMessage(GetRawMessageInputSchema.parse(input)),
    getFileHistory: (input) => search.getFileHistory(GetFileHistoryInputSchema.parse(input)),
    getFailures: (input) => search.getFailures(GetFailuresInputSchema.parse(input)),
  });
});

export const useSessionSearchStreamHandlers = defineSetup(() => {
  const search = inject(SessionSearchService);
  inject(StreamServerService).useHandlers(SessionSearchStreamContract, {
    search: async function* (input, { signal }) {
      const parsed = SearchSessionsInputSchema.parse(input);
      try {
        yield* search.searchSessions({ ...parsed, signal });
      } catch (error) {
        if (signal?.aborted) return;
        throw error;
      }
    },
  });
});
