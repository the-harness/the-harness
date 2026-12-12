import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { InteractionHostService } from "./index.ts";
import { InteractionRpcContract, InteractionStateSyncContract } from "./variants.ts";

export const useInteractionStateSyncHandlers = defineSetup(() => {
  const host = inject(InteractionHostService);
  inject(StateSyncServerService).useHandlers(InteractionStateSyncContract, {
    active: () => host.active,
  });
});

export const useInteractionRpcHandlers = defineSetup(() => {
  const host = inject(InteractionHostService);
  const { resolve } = InteractionRpcContract.endpoints;
  inject(RpcServerService).useHandlers(InteractionRpcContract, {
    resolve(input) {
      const { id, result } = resolve.input.parse(input);
      return host.resolve(id, result);
    },
  });
});
