import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { HarnessIdentityRpcContract } from "./contract.ts";
import { HarnessIdentityService } from "./index.ts";

export const useHarnessIdentityRpcHandlers = defineSetup(() => {
  const identity = inject(HarnessIdentityService);
  inject(RpcServerService).useHandlers(HarnessIdentityRpcContract, {
    get: () => ({ harnessId: identity.id }),
  });
});
