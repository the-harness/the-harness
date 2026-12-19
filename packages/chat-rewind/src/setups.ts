import { defineSetup, inject, optionalInject } from "@harness/di";
import { Message } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ChatRewindRpcContract, ChatRewindStateSyncContract } from "./contract.ts";
import { ChatRewindService } from "./service.ts";

export const useChatRewindRpcHandlers = defineSetup(() => {
  const service = inject(ChatRewindService);
  const available = new SyncedValueHost(true);
  inject(RpcServerService).useHandlers(ChatRewindRpcContract, {
    rewind: async (input) => {
      const message = await service.rewind(
        ChatRewindRpcContract.endpoints.rewind.input.parse(input),
      );
      return { message: Message.serialize(message) };
    },
  });
  optionalInject(StateSyncServerService)?.useHandlers(ChatRewindStateSyncContract, {
    available: () => available,
  });
});
