import type { MessageId } from "@harness/llm";

export interface ChatTurnOutlineEntry {
  readonly id: MessageId;
  readonly label: string;
}
