import { AllAccessCapabilities, useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionListService } from "@harness/session-list";
import { SessionManager } from "@harness/session-manager";
import {
  SessionAccessResource,
  SessionCreateCapability,
  SessionPromptCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncServerService } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { SessionDraftRpcContract, SessionDraftStateSyncContract } from "./contract.ts";
import { SessionDraftService } from "./index.ts";

export const useSessionDraftRemoveHook = defineSetup(() => {
  const drafts = inject(SessionDraftService);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    drafts.delete(id);
    next();
  });
});

export const useSessionDraftListHook = defineSetup(() => {
  const drafts = inject(SessionDraftService);
  const list = optionalInject(SessionListService);
  if (!list) return;
  list.hooks.shouldList.use((id, next) => {
    if (drafts.isDraft(id)) return false;
    return next(id);
  });
  drafts.hooks.mark.use((id, next) => {
    list.remove(id);
    next();
  });
  drafts.hooks.undraft.use((id, next) => {
    next();
    void list.sync(id);
  });
});

export const useSessionDraftStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionDraftService).host;
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionDraftStateSyncContract.endpoints.drafts.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(SessionDraftStateSyncContract, {
    drafts: ({ meta }) => {
      const access = requestAccess(meta);
      if (access.can(AllAccessCapabilities.create())) return host;
      const filtered = new Map<string, WorkspaceId | null>();
      for (const [id, ws] of host.items) {
        if (
          access.can(
            SessionReadCapability.create(),
            SessionAccessResource.create({ sessionId: id as SessionId }),
          )
        ) {
          filtered.set(id, ws);
        }
      }
      return filtered;
    },
  });
});

export const useSessionDraftRpcHandlers = defineSetup(() => {
  const drafts = inject(SessionDraftService);
  const requestAccess = useRequestAccess();
  const { mark, undraft } = SessionDraftRpcContract.endpoints;
  useAccessGuard([mark.route, undraft.route], () => true);
  inject(RpcServerService).useHandlers(SessionDraftRpcContract, {
    mark: (input, ctx) => {
      const { id, workspaceId } = mark.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionCreateCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      drafts.mark(id, workspaceId);
    },
    undraft: (input, ctx) => {
      const { id } = undraft.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionPromptCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      drafts.undraft(id);
    },
  });
});
