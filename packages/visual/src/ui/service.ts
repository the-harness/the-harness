import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { shallowReactive } from "reactivity";
import { VisualRpcContract, type VisualDocument } from "../contract.ts";

export class UiVisualService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessions = inject(UiSessionManagerService);
  readonly documents = shallowReactive(new Map<string, VisualDocument>());

  async readFile(path: string, sessionId?: SessionId, force = false): Promise<VisualDocument> {
    const resolvedSessionId = sessionId ?? this.sessions.activeId.value;
    if (!resolvedSessionId) {
      throw new Error("No active session to load visualization");
    }
    const key = `${resolvedSessionId}:${path}`;
    if (!force) {
      const cached = this.documents.get(key);
      if (cached) return cached;
    }
    const doc = await this.chatManager
      .scope(resolvedSessionId)
      .get(RpcClientService)
      .use(VisualRpcContract)
      .readFile({ path });
    this.documents.set(key, doc);
    return doc;
  }
}
