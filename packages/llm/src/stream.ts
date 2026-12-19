import {
  BlockChunk,
  BlockEndChunk,
  type LlmChunk,
  TextDeltaChunk,
  TextStartChunk,
  ThinkingDeltaChunk,
  ThinkingStartChunk,
  ToolCallDeltaChunk,
  ToolCallStartChunk,
} from "./chunk.ts";
import {
  AssistantMessage,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  type ContentBlock,
} from "./message.ts";
import type { VariantProps } from "@harness/variants";

export function mergeStreamChunk(
  message: AssistantMessage | undefined,
  chunk: LlmChunk,
): AssistantMessage | undefined {
  if (!(chunk instanceof BlockChunk)) return message;
  const block = nextBlock(message?.content[chunk.index], chunk);
  if (!block) return message;
  // A streaming draft has no provider or model until the final response replaces it.
  const draft: Pick<VariantProps<AssistantMessage>, "content"> = { content: [] };
  const base = message ?? AssistantMessage.create(draft as VariantProps<AssistantMessage>);
  const content = [...base.content];
  content[chunk.index] = block;
  return AssistantMessage.create({
    id: base.id,
    meta: base.meta,
    provider: base.provider,
    model: base.model,
    content,
  });
}

function nextBlock(current: ContentBlock | undefined, chunk: BlockChunk): ContentBlock | undefined {
  if (chunk instanceof BlockEndChunk) return chunk.block;
  if (chunk instanceof TextStartChunk) return TextBlock.create({ text: "" });
  if (chunk instanceof TextDeltaChunk) {
    const text = current instanceof TextBlock ? current.text : "";
    return TextBlock.create({ text: text + chunk.delta });
  }
  if (chunk instanceof ThinkingStartChunk) return ThinkingBlock.create({ thinking: "" });
  if (chunk instanceof ThinkingDeltaChunk) {
    const thinking = current instanceof ThinkingBlock ? current.thinking : "";
    return ThinkingBlock.create({ thinking: thinking + chunk.delta });
  }
  if (chunk instanceof ToolCallStartChunk) {
    return ToolCallBlock.create({ id: chunk.id, name: chunk.name, arguments: "" });
  }
  if (chunk instanceof ToolCallDeltaChunk && current instanceof ToolCallBlock) {
    return ToolCallBlock.create({
      id: current.id,
      name: current.name,
      arguments: current.arguments + chunk.delta,
    });
  }
  return undefined;
}
