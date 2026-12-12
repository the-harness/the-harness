import { AgentLoop } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { defineSetup, inject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { ModelProviderManager } from "@harness/model-provider";
import { AgentMailMessage } from "@harness/subagent";
import { ToolCallService } from "@harness/tool-call";
import { watch } from "reactivity";
import { DshSubagentService } from "./service.ts";
import {
  createListAgentsTool,
  createListSubagentModelsTool,
  createSendMessageTool,
  createSubagentForkTool,
  createSubagentTool,
  createWaitAgentTool,
} from "./tools.ts";

export const useDshSubagentToolCallTrackingHook = defineSetup(() => {
  const dshSubagent = inject(DshSubagentService);
  if (!dshSubagent.isSubagent) return;
  inject(ToolCallService).hooks.execute.use(({ call }, next) => {
    dshSubagent.recordToolCall(call.id);
    return next();
  });
});

export const useDshSubagentBatchInputClearingHook = defineSetup(() => {
  const dshSubagent = inject(DshSubagentService);
  if (!dshSubagent.isSubagent) return;
  const control = inject(ChatControlService);
  watch(
    () => control.runId.value,
    (runId, prev) => {
      if (runId !== null && prev === null) dshSubagent.clearLastCall();
    },
  );
});

export const useDshSubagentRunEndHook = defineSetup(() => {
  const dshSubagent = inject(DshSubagentService);
  if (!dshSubagent.isSubagent) return;
  inject(ChatControlService).hooks.runEnd.use((end, next) => {
    next();
    const sentToParent = dshSubagent.consumeLastCallDelivered();
    const subject = `Background subagent ${dshSubagent.selfName()}`;
    let summary: string;
    if (end.stopReason === "aborted") {
      summary = `${subject} was stopped before it finished.`;
    } else if (end.stopReason === "error") {
      summary = `${subject} failed before it finished.`;
    } else {
      summary = `${subject} finished and will do no further work unless you send it more.`;
    }

    const closing = sentToParent
      ? "It sent you a message just before finishing, so its closing message is omitted."
      : end.reply && end.reply.trim().length > 0
        ? `Its closing message:\n\n${end.reply}`
        : "It left no closing message.";

    const diagnostic = end.stopReason === "error" && end.error ? `\n\nError: ${end.error}` : "";
    dshSubagent.notifyParent(`${summary}\n\n${closing}${diagnostic}`);
  });
});

export const useDshSubagentBatchMessagesHook = defineSetup(() => {
  inject(AgentLoop).hooks.batchMessages.use(async (history, next) => {
    const messages = await next(history);
    return messages.map((msg) => {
      if (!(msg instanceof AgentMailMessage)) return msg;
      const body = msg.content
        .filter((b): b is TextBlock => b instanceof TextBlock)
        .map((b) => b.text)
        .join("\n");
      return UserMessage.create({
        id: msg.id,
        content: [TextBlock.create({ text: `Agent ${msg.sender} sent a message: ${body}` })],
      });
    });
  });
});

export const useSubagentTool = defineSetup(() => {
  inject(ToolCallService).useTool(createSubagentTool(inject(DshSubagentService)));
});

export const useSubagentForkTool = defineSetup(() => {
  inject(ToolCallService).useTool(createSubagentForkTool(inject(DshSubagentService)));
});

export const useSendMessageTool = defineSetup(() => {
  inject(ToolCallService).useTool(createSendMessageTool(inject(DshSubagentService)));
});

export const useListAgentsTool = defineSetup(() => {
  inject(ToolCallService).useTool(createListAgentsTool(inject(DshSubagentService)));
});

export const useWaitAgentTool = defineSetup(() => {
  inject(ToolCallService).useTool(createWaitAgentTool(inject(DshSubagentService)));
});

export const useListSubagentModelsTool = defineSetup(() => {
  inject(ToolCallService).useTool(createListSubagentModelsTool(inject(ModelProviderManager)));
});
