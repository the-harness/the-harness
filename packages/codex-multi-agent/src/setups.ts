import { StopField } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { onScopeDispose } from "reactivity";
import {
  AbortedErrorInfo,
  AssistantMessage,
  extractText,
  type Message,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  type ToolCallId,
  UserMessage,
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

// Render inter-agent mail as user messages so thinking-mode providers (e.g. DeepSeek/Anthropic)
// do not reject synthetic assistant turns lacking `thinking` blocks or trailing assistant prefill.
function toUserMessage(message: AgentMailMessage): UserMessage {
  return UserMessage.create({
    id: message.id,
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

export const useCodexMultiAgentIdleHook = defineSetup(() => {
  if (!isCodexSubagent()) return;
  const multiAgent = inject(CodexMultiAgentService);
  const control = inject(ChatControlService);
  const context = inject(Context);
  control.hooks.idle.use((_, next) => {
    next();
    const stop = context.state.get(StopField);
    if (stop instanceof AbortedErrorInfo) return;
    const head = context.head;
    const reply = head instanceof AssistantMessage ? extractText(head.content) : "";
    multiAgent.deliverFinalAnswer(
      stop !== undefined ? text.erroredPayload(stop.message ?? "") : reply,
    );
  });
  onScopeDispose(() => {
    multiAgent.deliverShutdown();
  });
});

export const useCodexMultiAgentBatchMessagesHook = defineSetup(() => {
  const multiAgent = inject(CodexMultiAgentService);
  const context = inject(Context);
  inject(ModelInput).hooks.build.use(async (history, next) => {
    multiAgent.ensureRoleSeeded(history);
    const head = context.head;
    const sourceMessages = await next(history);
    // Only a committing build shows the mail to the model; side-question builds leave the head.
    if (context.head !== head) multiAgent.markMailSeen();
    const sessionId = multiAgent.sessionId;
    const messages: Message[] = [];
    // Mail that arrived while tools ran must not split a tool call from its results.
    const deferred: Message[] = [];
    const open = new Set<ToolCallId>();
    for (const message of sourceMessages) {
      const role = message.meta.get(RoleField);
      // Role instructions inherited through a fork belong to an ancestor.
      if (role !== undefined && role !== sessionId) continue;
      if (message instanceof AgentMailMessage) {
        (open.size > 0 ? deferred : messages).push(toUserMessage(message));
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
