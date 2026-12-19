import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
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
  optionalInject(SessionManager)?.hooks.archive.use((id, next) => {
    pins.unpin(id);
    next();
  });
});

export const useSessionPinStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionPinService).host;
  inject(StateSyncServerService).useHandlers(SessionPinStateSyncContract, {
    pinned: () => host,
  });
});

export const useSessionPinRpcHandlers = defineSetup(() => {
  const pins = inject(SessionPinService);
  const { pin, unpin } = SessionPinRpcContract.endpoints;
  inject(RpcServerService).useHandlers(SessionPinRpcContract, {
    pin: (input) => pins.pin(pin.input.parse(input).id),
    unpin: (input) => pins.unpin(unpin.input.parse(input).id),
  });
});
