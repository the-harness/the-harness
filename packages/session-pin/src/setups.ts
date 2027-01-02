import { AllAccessCapabilities, useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionManager } from "@harness/session-manager";
import {
  SessionAccessResource,
  SessionManageCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionPinRpcContract, SessionPinStateSyncContract } from "./contract.ts";
import { SessionPinService } from "./index.ts";

export const useSessionPinRemoveHook = defineSetup(() => {
  const pins = inject(SessionPinService);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    pins.unpin(id);
    next();
  });
});

export const useSessionPinArchiveHook = defineSetup(() => {
  const pins = inject(SessionPinService);
  optionalInject(SessionArchiveService)?.hooks.archive.use((id, next) => {
    pins.unpin(id);
    next();
  });
});

export const useSessionPinStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionPinService).host;
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionPinStateSyncContract.endpoints.pinned.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(SessionPinStateSyncContract, {
    pinned: ({ meta }) => {
      const access = requestAccess(meta);
      if (access.can(AllAccessCapabilities.create())) return host;
      const filtered = new Map<string, number>();
      for (const [id, pinnedAt] of host.items) {
        if (
          access.can(
            SessionReadCapability.create(),
            SessionAccessResource.create({ sessionId: id as SessionId }),
          )
        ) {
          filtered.set(id, pinnedAt);
        }
      }
      return filtered;
    },
  });
});

export const useSessionPinRpcHandlers = defineSetup(() => {
  const pins = inject(SessionPinService);
  const requestAccess = useRequestAccess();
  const { pin, unpin } = SessionPinRpcContract.endpoints;
  useAccessGuard([pin.route, unpin.route], () => true);
  inject(RpcServerService).useHandlers(SessionPinRpcContract, {
    pin: (input, ctx) => {
      const { id } = pin.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      return pins.pin(id);
    },
    unpin: (input, ctx) => {
      const { id } = unpin.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionManageCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      return pins.unpin(id);
    },
  });
});
