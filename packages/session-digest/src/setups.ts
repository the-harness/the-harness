import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionDigestRpcContract, SessionDigestStateSyncContract } from "./contract.ts";
import { SessionDigestStore } from "./index.ts";

export const useSessionDigestStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionDigestStore).host;
  inject(StateSyncServerService).useHandlers(SessionDigestStateSyncContract, {
    digests: () => host,
  });
});

export const useSessionDigestRpcHandlers = defineSetup(() => {
  const digestStore = inject(SessionDigestStore);
  const { init } = SessionDigestRpcContract.endpoints;
  inject(RpcServerService).useHandlers(SessionDigestRpcContract, {
    init: (input) => {
      const { id, workspaceId } = init.input.parse(input);
      digestStore.initSession(id, workspaceId);
    },
  });
});

export const useSessionDigestRemoveHook = defineSetup(() => {
  const digestStore = inject(SessionDigestStore);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    digestStore.delete(id);
    next();
  });
});
