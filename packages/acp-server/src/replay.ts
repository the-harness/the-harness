import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { ChatTranscriptService } from "@harness/chat-transcript";
import {
  AssistantMessage,
  Message,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import {
  harnessContentToAcpBlocks,
  harnessContentToToolCallContent,
  inferToolKind,
} from "./content.ts";

function parseJsonSafe(raw: string): Record<string, unknown> | undefined {
  if (!raw.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { raw };
  } catch {
    return { raw };
  }
}

export async function replaySessionHistory(
  transcript: ChatTranscriptService,
  emit: (update: SessionUpdate) => Promise<void>,
): Promise<void> {
  const pages: Message[][] = [];
  let before: number | undefined;

  while (true) {
    const page = await transcript.loadMessages({ before, limit: 100 });
    const decoded = page.entries.map((entry) => Message.deserialize<Message>(entry.message));
    pages.push(decoded);
    if (!page.hasMore || page.nextBefore === null) break;
    before = page.nextBefore;
  }

  const messages = pages.reverse().flat();
  for (const message of messages) {
    if (message instanceof UserMessage) {
      for (const block of harnessContentToAcpBlocks(message.content)) {
        await emit({
          sessionUpdate: "user_message_chunk",
          content: block,
          messageId: message.id,
        });
      }
      continue;
    }

    if (message instanceof AssistantMessage) {
      for (const block of message.content) {
        if (block instanceof ThinkingBlock && block.thinking) {
          await emit({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: block.thinking },
            messageId: message.id,
          });
        } else if (block instanceof TextBlock) {
          await emit({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: block.text },
            messageId: message.id,
          });
        } else if (block instanceof ToolCallBlock) {
          await emit({
            sessionUpdate: "tool_call",
            toolCallId: block.id,
            title: block.name,
            name: block.name,
            kind: inferToolKind(block.name),
            status: "pending",
            rawInput: parseJsonSafe(block.arguments) ?? null,
          });
        }
      }
      continue;
    }

    if (message instanceof ToolResultMessage) {
      const content = harnessContentToToolCallContent(message.content);
      await emit({
        sessionUpdate: "tool_call_update",
        toolCallId: message.toolCallId,
        status: message.isError ? "failed" : "completed",
        content: content.length > 0 ? content : null,
      });
    }
  }
}
