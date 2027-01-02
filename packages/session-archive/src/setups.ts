import {
  AllAccessCapabilities,
  useAccessGuard,
  useRequestAccess,
  type RequestAccess,
} from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { SessionListService } from "@harness/session-list";
import { SessionManager, type SessionId } from "@harness/session-manager";
import {
  SessionAccessResource,
  SessionManageCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { SessionArchiveService } from "./service.ts";
import { SessionArchiveRpcContract } from "./types.ts";

function canReadSession(access: RequestAccess, sessionId: SessionId): boolean {
  return access.can(SessionReadCapability.create(), SessionAccessResource.create({ sessionId }));
}

export const useSessionArchiveManagerRemoveHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    archive.delete(id);
    next();
  });
});

export const useSessionArchiveDigestEvictHook = defineSetup(() => {
  const digests = optionalInject(SessionDigestStore);
  inject(SessionArchiveService).hooks.archive.use((id, next) => {
    digests?.evict(id);
    next();
  });
});

export const useSessionArchiveListHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  const list = optionalInject(SessionListService);
  if (!list) return;
  list.hooks.shouldList.use(async (id, next) => {
    if (await archive.isArchived(id)) return false;
    return next(id);
  });
  archive.hooks.archive.use((id, next) => {
    list.remove(id);
    next();
  });
  archive.hooks.unarchive.use((id, next) => {
    void list.sync(id);
    next();
  });
});

export const useSessionArchiveRpcHandlers = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  const requestAccess = useRequestAccess();
  const { list, archive: archiveEp, unarchive } = SessionArchiveRpcContract.endpoints;
  useAccessGuard([list.route, archiveEp.route, unarchive.route], () => true);
  inject(RpcServerService).useHandlers(SessionArchiveRpcContract, {
    list: (input, ctx) => {
      const { cursor, limit, query } = list.input.parse(input);
      const access = requestAccess(ctx.meta);
      const canRead = access.can(AllAccessCapabilities.create())
        ? undefined
        : (id: SessionId) => canReadSession(access, id);
      return archive.list({ cursor, limit, query, canRead });
    },
    archive: (input, ctx) => {
      const { id } = archiveEp.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      archive.archive(id);
    },
    unarchive: (input, ctx) => {
      const { id } = unarchive.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      archive.unarchive(id);
    },
  });
});
