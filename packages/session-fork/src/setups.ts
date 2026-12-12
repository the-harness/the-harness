import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { SessionForkRpcContract } from "./contract.ts";
import { SessionForkService } from "./service.ts";

export const useSessionForkRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const service = inject(SessionForkService);
    inject(RpcServerService).useHandlers(SessionForkRpcContract, {
      fork: (input) => service.fork(SessionForkRpcContract.endpoints.fork.input.parse(input)),
    });
    next();
  });
});
