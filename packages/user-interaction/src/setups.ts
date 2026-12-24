import { AllAccessCapabilities, useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import {
  SessionAccessResource,
  SessionControlCapability,
  SessionPromptCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncServerService } from "@harness/state-sync";
import { ExtensibleVariants } from "@harness/variants";
import { InteractionHostService } from "./index.ts";
import {
  ApprovalInteraction,
  InteractionRpcContract,
  InteractionStateSyncContract,
  UserInputInteraction,
  type InteractionEntry,
} from "./variants.ts";

export const useInteractionStateSyncHandlers = defineSetup(() => {
  const host = inject(InteractionHostService);
  const requestAccess = useRequestAccess();
  useAccessGuard(InteractionStateSyncContract.endpoints.active.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(InteractionStateSyncContract, {
    active: ({ meta }) => {
      const access = requestAccess(meta);
      if (access.can(AllAccessCapabilities.create())) return host.active;
      const filtered = new Map<string, readonly InteractionEntry[]>();
      for (const [id, entries] of host.active.items) {
        if (
          access.can(
            SessionReadCapability.create(),
            SessionAccessResource.create({ sessionId: id as SessionId }),
          )
        ) {
          filtered.set(id, entries);
        }
      }
      return filtered;
    },
  });
});

export const useInteractionRpcHandlers = defineSetup(() => {
  const host = inject(InteractionHostService);
  const requestAccess = useRequestAccess();
  const { resolve } = InteractionRpcContract.endpoints;
  useAccessGuard(resolve.route, () => true);
  inject(RpcServerService).useHandlers(InteractionRpcContract, {
    resolve(input, ctx) {
      const { id, result } = resolve.input.parse(input);
      let entry: InteractionEntry | undefined;
      for (const entries of host.active.items.values()) {
        const hit = entries.find((e) => e.id === id);
        if (hit) {
          entry = hit;
          break;
        }
      }
      if (!entry) return false;
      const access = requestAccess(ctx.meta);
      const resource = SessionAccessResource.create({ sessionId: entry.sessionId });
      if (ExtensibleVariants.isFallback(entry.request)) {
        access.assert(AllAccessCapabilities.create());
      } else if (entry.request instanceof ApprovalInteraction) {
        access.assert(SessionControlCapability.create(), resource);
      } else if (entry.request instanceof UserInputInteraction) {
        access.assert(SessionPromptCapability.create(), resource);
      } else {
        access.assert(AllAccessCapabilities.create());
      }
      return host.resolve(id, result);
    },
  });
});
