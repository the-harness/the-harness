import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { ScratchWorkspaceRpcContract } from "./contract.ts";
import { ScratchWorkspaceService } from "./index.ts";

export const useScratchWorkspaceRpcHandlers = defineSetup(() => {
  const scratchWorkspace = inject(ScratchWorkspaceService);
  inject(RpcServerService).useHandlers(ScratchWorkspaceRpcContract, {
    ensure: () => scratchWorkspace.ensure(),
  });
});
