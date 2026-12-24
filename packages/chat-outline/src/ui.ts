import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { ChatOutlineRpcContract } from "./contract.ts";
import type { ChatTurnOutlineEntry } from "./types.ts";

export class UiChatOutlineService {
  private readonly rpc = inject(RpcClientService).use(ChatOutlineRpcContract);

  loadTurnOutline(): Promise<readonly ChatTurnOutlineEntry[]> {
    return this.rpc.loadTurnOutline();
  }
}

export type { ChatTurnOutlineEntry } from "./types.ts";
export { default as ConversationOutlinePanel } from "./ConversationOutlinePanel.vue";
