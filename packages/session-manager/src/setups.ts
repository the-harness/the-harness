import { brand } from "@harness/brand";
import {
  AllAccessCapabilities,
  useAccessGuard,
  useRequestAccess,
  type RequestAccess,
} from "@harness/access";
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { LinkedTree } from "@harness/linked-tree";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { ServerTransport } from "@harness/transport";
import {
  SessionAccessResource,
  SessionCreateCapability,
  SessionManageCapability,
  SessionPromptCapability,
  SessionReadCapability,
} from "./access.ts";
import { SessionsRpcContract, SessionsStateSyncContract } from "./contract.ts";
import { SessionManager } from "./index.ts";
import type { SessionId } from "./types.ts";

function canReadSession(access: RequestAccess, sessionId: SessionId): boolean {
  return access.can(SessionReadCapability.create(), SessionAccessResource.create({ sessionId }));
}

// Unreadable parents are dropped so shared children surface as top-level items without leaking private parent ids.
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

export const useSessionsStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionManager).host;
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionsStateSyncContract.endpoints.items.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(SessionsStateSyncContract, {
    items: ({ meta }) => {
      const access = requestAccess(meta);
      return access.can(AllAccessCapabilities.create())
        ? host
        : projectReadableSessions(access, host.items);
    },
  });
});

export const useSessionsRpcHandlers = defineSetup(() => {
  const manager = inject(SessionManager);
  const requestAccess = useRequestAccess();
  const { create, remove, undraft } = SessionsRpcContract.endpoints;
  useAccessGuard([create.route, remove.route, undraft.route], () => true);
  inject(RpcServerService).useHandlers(SessionsRpcContract, {
    create: async (input, ctx) => {
      const parsed = create.input.parse(input);
      const id = parsed.id ?? brand<SessionId>(crypto.randomUUID());
      const access = requestAccess(ctx.meta);
      // The workspace binding comes from SessionDigestRpc.init, which callers run first.
      access.assert(
        SessionCreateCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      if (parsed.parentId !== undefined) {
        access.assert(
          SessionManageCapability.create(),
          SessionAccessResource.create({ sessionId: parsed.parentId }),
        );
      }
      await manager.create({ ...parsed, id });
    },
    remove: (input, ctx) => {
      const { id } = remove.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      return manager.remove(id);
    },
    undraft: (input, ctx) => {
      const { id } = undraft.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionPromptCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      return manager.undraft(id);
    },
  });
});

export const useSessionTransportSetupHook = defineSetup(() => {
  const transport = inject(ServerTransport);
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    useServices([
      [ServerTransport, transport.childScope(id)],
      RpcServerService,
      StreamServerService,
      StateSyncServerService,
    ]);
    next();
  });
});

export const useSessionBranchRemoveHook = defineSetup(() => {
  const tree = optionalInject(LinkedTree);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    tree?.deleteBranch(`session:${id}`);
    next();
  });
});
