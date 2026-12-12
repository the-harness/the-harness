import { AgentLoop } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { defineSetup, inject } from "@harness/di";
import {
  AssistantMessage,
  extractText,
  type Message,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
} from "@harness/llm";
import { AgentMailMessage } from "@harness/subagent";
import { ToolCallService } from "@harness/tool-call";
import * as text from "./instructions.ts";
import { CodexMultiAgentService, isCodexSubagent, RoleField } from "./service.ts";
import {
  createCodexListAgentsTool,
  createCodexSendMessageTool,
  createCodexWaitAgentTool,
  createFollowupTaskTool,
  createInterruptAgentTool,
  createSpawnAgentTool,
} from "./tools.ts";

// Upstream renders inter-agent mail as assistant messages in the analysis channel.
function toAssistant(message: AgentMailMessage): AssistantMessage {
  return AssistantMessage.create({
    id: message.id,
    provider: "harness",
    model: "inter-agent",
    content: [
      TextBlock.create({
        text: text.envelope(
          message.kind,
          message.recipient,
          message.sender,
          extractText(message.content),
        ),
      }),
    ],
  });
}

export const useCodexMultiAgentRunEndHook = defineSetup(() => {
  if (!isCodexSubagent()) return;
  const multiAgent = inject(CodexMultiAgentService);
  inject(ChatControlService).hooks.runEnd.use((end, next) => {
    next();
    if (end.stopReason === "aborted") return;
    const payload =
      end.stopReason === "error" ? text.erroredPayload(end.error ?? "") : (end.reply ?? "");
    multiAgent.deliverFinalAnswer(payload);
  });
});

export const useCodexMultiAgentBatchMessagesHook = defineSetup(() => {
  const multiAgent = inject(CodexMultiAgentService);
  inject(AgentLoop).hooks.batchMessages.use(async (history, next) => {
    multiAgent.ensureRoleSeeded(history);
    const sourceMessages = await next(history);
    multiAgent.markMailSeen();
    const sessionId = multiAgent.sessionId;
    const messages: Message[] = [];
    // Mail that arrived while tools ran must not split a tool call from its results.
    const deferred: Message[] = [];
    const open = new Set<string>();
    for (const message of sourceMessages) {
      const role = message.meta.get(RoleField);
      // Role instructions inherited through a fork belong to an ancestor.
      if (role !== undefined && role !== sessionId) continue;
      if (message instanceof AgentMailMessage) {
        (open.size > 0 ? deferred : messages).push(toAssistant(message));
        continue;
      }
      if (message instanceof AssistantMessage) {
        for (const block of message.content) if (block instanceof ToolCallBlock) open.add(block.id);
      }
      messages.push(message);
      if (message instanceof ToolResultMessage) {
        open.delete(message.toolCallId);
        if (open.size === 0) messages.push(...deferred.splice(0));
      }
    }
    messages.push(...deferred);
    return messages;
  });
});

export const useSpawnAgentTool = defineSetup(() => {
  inject(ToolCallService).useTool(createSpawnAgentTool(inject(CodexMultiAgentService)));
});

export const useCodexSendMessageTool = defineSetup(() => {
  inject(ToolCallService).useTool(createCodexSendMessageTool(inject(CodexMultiAgentService)));
});

export const useFollowupTaskTool = defineSetup(() => {
  inject(ToolCallService).useTool(createFollowupTaskTool(inject(CodexMultiAgentService)));
});

export const useCodexWaitAgentTool = defineSetup(() => {
  inject(ToolCallService).useTool(createCodexWaitAgentTool(inject(CodexMultiAgentService)));
});

export const useInterruptAgentTool = defineSetup(() => {
  inject(ToolCallService).useTool(createInterruptAgentTool(inject(CodexMultiAgentService)));
});

export const useCodexListAgentsTool = defineSetup(() => {
  inject(ToolCallService).useTool(createCodexListAgentsTool(inject(CodexMultiAgentService)));
});
