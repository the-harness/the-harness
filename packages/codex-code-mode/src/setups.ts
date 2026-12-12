import { AgentLoop } from "@harness/agent-loop";
import { CodexQuickJsRuntimeService } from "@harness/codex-quickjs-runtime";
import { createDescriptor, defineSetup, inject, useServices } from "@harness/di";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { AddToolMessage, RemoveToolMessage } from "@harness/llm-tool-update";
import { ToolCallService } from "@harness/tool-call";
import { CODE_MODE_EXEC_TOOL_NAME, CODE_MODE_WAIT_TOOL_NAME } from "./pragma.ts";
import { CodexCodeModeService, type CodexCodeModeOptions } from "./service.ts";
import {
  createCodexExecTool,
  createCodexToolSearchTool,
  createCodexWaitTool,
} from "./tools.ts";

export const useCodexCodeMode = defineSetup((options: CodexCodeModeOptions = {}) => {
  useServices([
    CodexQuickJsRuntimeService,
    createDescriptor(CodexCodeModeService, options),
  ]);
  const service = inject(CodexCodeModeService);
  const toolCall = inject(ToolCallService);
  toolCall.useTool(createCodexExecTool(service));
  toolCall.useTool(createCodexWaitTool(service));
  if (options.toolSearch !== false) {
    toolCall.useTool(createCodexToolSearchTool(service));
  }

  toolCall.hooks.execute.use(async (input, next) => {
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
        });
      }
    }
    return result;
  });

  if (options.mode === "code-mode-only") {
    const visibleTools = new Set([
      CODE_MODE_EXEC_TOOL_NAME,
      CODE_MODE_WAIT_TOOL_NAME,
      ...(options.directOnlyTools ?? []),
    ]);
    inject(AgentLoop).hooks.batchMessages.use(async (history, next) => {
      const messages = await next(history);
      return messages.filter((msg) => {
        if (msg instanceof AddToolMessage) return visibleTools.has(msg.tool.name);
        if (msg instanceof RemoveToolMessage) return visibleTools.has(msg.toolName);
        return true;
      });
    });
  } else if (options.isDeferredTool) {
    inject(AgentLoop).hooks.batchMessages.use(async (history, next) => {
      const messages = await next(history);
      return messages.filter((msg) => {
        if (msg instanceof AddToolMessage) {
          return !service.isDeferredToolName(msg.tool.name) || service.isDiscovered(msg.tool.name);
        }
        if (msg instanceof RemoveToolMessage) {
          return !service.isDeferredToolName(msg.toolName) || service.isDiscovered(msg.toolName);
        }
        return true;
      });
    });
  }
});
