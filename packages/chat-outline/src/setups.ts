import { useAccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionReadCapability } from "@harness/session-manager/access";
import { ChatOutlineRpcContract } from "./contract.ts";
import { ChatOutlineService } from "./index.ts";

export const useChatOutlineRpcHandlers = defineSetup(() => {
  const outline = inject(ChatOutlineService);
  useAccessGuard([ChatOutlineRpcContract.endpoints.loadTurnOutline.route], (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(RpcServerService).useHandlers(ChatOutlineRpcContract, {
    loadTurnOutline: () => outline.loadTurnOutline(),
  });
});
