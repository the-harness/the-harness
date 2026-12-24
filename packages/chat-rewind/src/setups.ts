import { useAccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { Message } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import {
  SessionManageCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ChatRewindRpcContract, ChatRewindStateSyncContract } from "./contract.ts";
import { ChatRewindService } from "./service.ts";

export const useChatRewindRpcHandlers = defineSetup(() => {
  const service = inject(ChatRewindService);
  const available = new SyncedValueHost(true);
  useAccessGuard(ChatRewindRpcContract.endpoints.rewind.route, (a) =>
    a.can(SessionManageCapability.create()),
  );
  inject(RpcServerService).useHandlers(ChatRewindRpcContract, {
    rewind: async (input) => {
      const message = await service.rewind(
        ChatRewindRpcContract.endpoints.rewind.input.parse(input),
      );
      return { message: Message.serialize(message) };
    },
  });
  useAccessGuard(ChatRewindStateSyncContract.endpoints.available.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(ChatRewindStateSyncContract, {
    available: () => available,
  });
});
