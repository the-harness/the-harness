import {
  AllAccessCapabilities,
  useAccessGuard,
  useRequestAccess,
  type RequestAccess,
} from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
import { SessionAccessResource, SessionReadCapability } from "@harness/session-manager/access";
import type { SessionId } from "@harness/session-manager/types";
import { SessionPinService } from "@harness/session-pin";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionListRpcContract, SessionListStateSyncContract } from "./contract.ts";
import { SessionListService } from "./index.ts";
import type { SessionListItem } from "./types.ts";

function canReadSession(access: RequestAccess, sessionId: SessionId): boolean {
  return access.can(SessionReadCapability.create(), SessionAccessResource.create({ sessionId }));
}

function projectReadableItems(
  access: RequestAccess,
  items: readonly SessionListItem[],
): SessionListItem[] {
  const result: SessionListItem[] = [];
  for (const item of items) {
    if (!canReadSession(access, item.id)) continue;
    if (item.parentId !== undefined && !canReadSession(access, item.parentId)) {
      const { parentId: _, ...rest } = item;
      result.push(rest);
    } else {
      result.push(item);
    }
  }
  return result;
}

export const useSessionListSyncHooks = defineSetup(() => {
  const list = inject(SessionListService);
  optionalInject(SessionManager)?.hooks.create.use(async (id, next) => {
    await next(id);
    await list.sync(id);
  });
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    list.remove(id);
    next();
  });
  optionalInject(SessionDigestStore)?.hooks.update.use(({ id }, next) => {
    void list.sync(id);
    next();
  });
  optionalInject(SessionPinService)?.hooks.change.use((_id, next) => {
    list.refresh();
    next();
  });
});

export const useSessionListStateSyncHandlers = defineSetup(() => {
  const service = inject(SessionListService);
  const requestAccess = useRequestAccess();
  useAccessGuard(
    [
      SessionListStateSyncContract.endpoints.hotItems.readRoute,
      SessionListStateSyncContract.endpoints.removedIds.readRoute,
    ],
    () => true,
  );
  inject(StateSyncServerService).useHandlers(SessionListStateSyncContract, {
    hotItems: ({ meta }) => {
      const access = requestAccess(meta);
      return access.can(AllAccessCapabilities.create())
        ? service.hotHost
        : projectReadableItems(access, service.hotHost.items);
    },
    removedIds: () => service.removedHost,
  });
});

export const useSessionListRpcHandlers = defineSetup(() => {
  const service = inject(SessionListService);
  const requestAccess = useRequestAccess();
  const { listBucket, resolveAncestors } = SessionListRpcContract.endpoints;
  useAccessGuard([listBucket.route, resolveAncestors.route], () => true);
  inject(RpcServerService).useHandlers(SessionListRpcContract, {
    listBucket: (input, ctx) => {
      const { bucket, cursor, limit } = listBucket.input.parse(input);
      const access = requestAccess(ctx.meta);
      const canRead = access.can(AllAccessCapabilities.create())
        ? undefined
        : (id: SessionId) => canReadSession(access, id);
      return service.listBucket(bucket, { cursor, limit, canRead });
    },
    resolveAncestors: async (input, ctx) => {
      const parsed = resolveAncestors.input.parse(input);
      const access = requestAccess(ctx.meta);
      const chain = await service.resolveAncestors(parsed.id);
      return access.can(AllAccessCapabilities.create())
        ? chain
        : projectReadableItems(access, chain);
    },
  });
});
