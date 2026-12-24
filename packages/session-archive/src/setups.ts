import {
  AllAccessCapabilities,
  useAccessGuard,
  useRequestAccess,
  type RequestAccess,
} from "@harness/access";
import { brand } from "@harness/brand";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager, type SessionId } from "@harness/session-manager";
import {
  SessionAccessResource,
  SessionManageCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionArchiveService } from "./service.ts";
import { SessionArchiveRpcContract, SessionArchiveStateSyncContract } from "./types.ts";

function canReadSession(access: RequestAccess, sessionId: SessionId): boolean {
  return access.can(SessionReadCapability.create(), SessionAccessResource.create({ sessionId }));
}

function projectReadableSessions<T extends { readonly id: SessionId; readonly parentId?: SessionId }>(
  access: RequestAccess,
  items: readonly T[],
): T[] {
  const result: T[] = [];
  for (const item of items) {
    if (!canReadSession(access, item.id)) continue;
    if (item.parentId !== undefined && !canReadSession(access, item.parentId)) {
      const { parentId: _, ...rest } = item;
      result.push(rest as T);
    } else {
      result.push(item);
    }
  }
  return result;
}

export const useSessionArchiveManagerArchiveHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  inject(SessionManager).hooks.archive.use((_id, next) => {
    void archive.refresh();
    return next();
  });
});

export const useSessionArchiveManagerUnarchiveHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  inject(SessionManager).hooks.unarchive.use((_id, next) => {
    void archive.refresh();
    return next();
  });
});

export const useSessionArchiveManagerRemoveHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  inject(SessionManager).hooks.remove.use((_id, next) => {
    void archive.refresh();
    return next();
  });
});

export const useSessionArchiveStateSyncHandlers = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionArchiveStateSyncContract.endpoints.items.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(SessionArchiveStateSyncContract, {
    items: ({ meta }) => {
      void archive.refresh();
      const access = requestAccess(meta);
      return access.can(AllAccessCapabilities.create())
        ? archive.host
        : projectReadableSessions(access, archive.host.items);
    },
  });
});

export const useSessionArchiveRpcHandlers = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  const requestAccess = useRequestAccess();
  const { archive: archiveEp, unarchive, remove } = SessionArchiveRpcContract.endpoints;
  useAccessGuard([archiveEp.route, unarchive.route, remove.route], () => true);
  inject(RpcServerService).useHandlers(SessionArchiveRpcContract, {
    archive: (input, ctx) => {
      const { id } = archiveEp.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: brand<SessionId>(id) }),
      );
      return archive.archive(id);
    },
    unarchive: (input, ctx) => {
      const { id } = unarchive.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: brand<SessionId>(id) }),
      );
      return archive.unarchive(id);
    },
    remove: (input, ctx) => {
      const { id } = remove.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: brand<SessionId>(id) }),
      );
      return archive.remove(id);
    },
  });
});
