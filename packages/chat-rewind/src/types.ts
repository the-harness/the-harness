import type { MessageId } from "@harness/llm";
import type { SerializedVariant } from "@harness/variants";

export interface ChatRewindOptions {
  readonly messageId: MessageId;
}

export interface ChatRewindResult {
  readonly message: SerializedVariant;
}
