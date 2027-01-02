import { useAccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { HarnessIdentityRpcContract } from "./contract.ts";
import { HarnessIdentityService } from "./index.ts";

export const useHarnessIdentityRpcHandlers = defineSetup(() => {
  const identity = inject(HarnessIdentityService);
  useAccessGuard(HarnessIdentityRpcContract.endpoints.get.route, () => true);
  inject(RpcServerService).useHandlers(HarnessIdentityRpcContract, {
    get: () => ({ harnessId: identity.id }),
  });
});
