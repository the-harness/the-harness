import { AgentLoop } from "@harness/agent-loop";
import { CodexQuickJsRuntimeService } from "@harness/codex-quickjs-runtime";
import { createDescriptor, defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { AddToolMessage, RemoveToolMessage } from "@harness/llm-tool-update";
import { ToolCallService } from "@harness/tool-call";
import { TransportClient } from "@harness/transport";
import { CODE_MODE_EXEC_TOOL_NAME, CODE_MODE_WAIT_TOOL_NAME } from "./pragma.ts";
import { RemoteRuntime } from "./remote.ts";
import { CodexCodeModeService, type CodexCodeModeOptions } from "./service.ts";
import {
  createCodexExecTool,
  createCodexToolSearchTool,
  createCodexWaitTool,
} from "./tools.ts";

export const useCodexCodeModeServices = defineSetup((options: CodexCodeModeOptions = {}) => {
  useServices([
    optionalInject(TransportClient) ? RemoteRuntime : CodexQuickJsRuntimeService,
    createDescriptor(CodexCodeModeService, options),
  ]);
});

export const useCodexExecTool = defineSetup(() => {
  inject(ToolCallService).useTool(createCodexExecTool(inject(CodexCodeModeService)));
});

export const useCodexWaitTool = defineSetup(() => {
  inject(ToolCallService).useTool(createCodexWaitTool(inject(CodexCodeModeService)));
});

export const useCodexToolSearchTool = defineSetup(() => {
  inject(ToolCallService).useTool(createCodexToolSearchTool(inject(CodexCodeModeService)));
});

export const useCodexCodeModeToolExecuteHook = defineSetup(() => {
  inject(ToolCallService).hooks.execute.use(async (input, next) => {
    const result = await next(input);
    const firstText = result.content[0] instanceof TextBlock ? result.content[0].text : undefined;
    if (
      (input.call.name === CODE_MODE_EXEC_TOOL_NAME ||
        input.call.name === CODE_MODE_WAIT_TOOL_NAME) &&
      !result.isError &&
      firstText !== undefined
    ) {
      if (firstText.startsWith("Script failed\n")) {
        return ToolResultMessage.create({
          toolCallId: result.toolCallId,
          toolName: result.toolName,
          content: result.content,
          isError: true,
          meta: result.meta,
        });
      }
      if (
        input.call.name === CODE_MODE_EXEC_TOOL_NAME &&
        firstText.startsWith("Script running with cell ID ")
      ) {
        return ToolResultMessage.create({
          toolCallId: result.toolCallId,
          toolName: result.toolName,
          content: result.content,
          isError: false,
          pending: true,
          meta: result.meta,
        });
      }
    }
    return result;
  });
});

export const useCodexCodeModePrepareMessagesHook = defineSetup(() => {
  const service = inject(CodexCodeModeService);
  inject(AgentLoop).hooks.prepareMessages.use(async (history, next) => {
    const messages = await next(history);
    return messages.filter((msg) => {
      if (msg instanceof AddToolMessage) return service.isModelTool(msg.tool.name);
      if (msg instanceof RemoveToolMessage) return service.isModelTool(msg.toolName);
      return true;
    });
  });
});
