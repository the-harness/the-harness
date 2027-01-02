import { brand } from "@harness/brand";
import { useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { LinkedTree } from "@harness/linked-tree";
import { RpcServerService } from "@harness/rpc";
import {
  SessionAccessResource,
  SessionCreateCapability,
  SessionManageCapability,
} from "./access.ts";
import { SessionsRpcContract } from "./contract.ts";
import { SessionManager } from "./index.ts";
import type { SessionId } from "./types.ts";

export const useSessionsRpcHandlers = defineSetup(() => {
  const manager = inject(SessionManager);
  const requestAccess = useRequestAccess();
  const { create, remove } = SessionsRpcContract.endpoints;
  useAccessGuard([create.route, remove.route], () => true);
  inject(RpcServerService).useHandlers(SessionsRpcContract, {
    create: async (input, ctx) => {
      const parsed = create.input.parse(input);
      const id = parsed.id ?? brand<SessionId>(crypto.randomUUID());
      requestAccess(ctx.meta).assert(
        SessionCreateCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      return manager.create(id);
    },
    remove: (input, ctx) => {
      const { id } = remove.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      manager.remove(id);
    },
  });
});

export const useSessionBranchRemoveHook = defineSetup(() => {
  const tree = optionalInject(LinkedTree);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    tree?.delete(`session:${id}`);
    next();
  });
});
