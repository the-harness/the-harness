import { StopField } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import {
  AbortedErrorInfo,
  AssistantMessage,
  extractText,
  TextBlock,
  UserMessage,
} from "@harness/llm";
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
    () => control.active.value,
    (active, prev) => {
      if (active && !prev) dshSubagent.clearLastCall();
    },
  );
});

// The loop is a continuous output; when it goes idle, report what it committed.
export const useDshSubagentIdleHook = defineSetup(() => {
  const dshSubagent = inject(DshSubagentService);
  if (!dshSubagent.isSubagent) return;
  const control = inject(ChatControlService);
  const context = inject(Context);
  control.hooks.idle.use((_, next) => {
    next();
    const stop = context.state.get(StopField);
    const aborted = stop instanceof AbortedErrorInfo;
    const subject = `Background subagent ${dshSubagent.selfName()}`;
    const summary = aborted
      ? `${subject} was stopped before it finished.`
      : stop !== undefined
        ? `${subject} failed before it finished.`
        : `${subject} finished and will do no further work unless you send it more.`;
    const sentToParent = dshSubagent.consumeLastCallDelivered();
    const head = context.head;
    const reply = head instanceof AssistantMessage ? extractText(head.content) : undefined;
    const closing = sentToParent
      ? "It sent you a message just before finishing, so its closing message is omitted."
      : reply && reply.trim().length > 0
        ? `Its closing message:\n\n${reply}`
        : "It left no closing message.";
    const diagnostic =
      stop !== undefined && !aborted && stop.message ? `\n\nError: ${stop.message}` : "";
    dshSubagent.notifyParent(`${summary}\n\n${closing}${diagnostic}`);
  });
});

export const useDshSubagentBatchMessagesHook = defineSetup(() => {
  inject(ModelInput).hooks.build.use(async (history, next) => {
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
