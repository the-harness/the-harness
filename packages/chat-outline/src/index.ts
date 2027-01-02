import { Context } from "@harness/context";
import { inject } from "@harness/di";
import { extractText, UserMessage } from "@harness/llm";
import type { ChatTurnOutlineEntry } from "./types.ts";

export class ChatOutlineService {
  private readonly context = inject(Context);

  async loadTurnOutline(): Promise<readonly ChatTurnOutlineEntry[]> {
    const entries: ChatTurnOutlineEntry[] = [];
    for await (const { message } of this.context.readBackward()) {
      if (!(message instanceof UserMessage) || !message.triggersStep) continue;
      entries.push({
        id: message.id,
        label:
          extractText(message.content).replace(/\s+/g, " ").trim().slice(0, 160) ||
          "User message",
      });
    }
    return entries.reverse();
  }
}
