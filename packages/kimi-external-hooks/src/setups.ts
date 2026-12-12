import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { extractText, MessageMeta, TextBlock, ToolResultMessage, UserMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose } from "reactivity";
import { KimiExternalHooksService } from "./service.ts";

export const useKimiExternalSessionHooks = defineSetup(() => {
  const externalHooks = optionalInject(KimiExternalHooksService);
  if (externalHooks === undefined) return;
  const cwd = inject(CwdService).cwd;
  void externalHooks.trigger("SessionStart", {
    cwd,
    matcherValue: "startup",
    inputData: { source: "startup" },
  });
  onScopeDispose(() => {
    void externalHooks.trigger("SessionEnd", {
      cwd,
      matcherValue: "dispose",
      inputData: { reason: "dispose" },
    });
  });
});

export const useKimiExternalToolExecuteHook = defineSetup(() => {
  const externalHooks = optionalInject(KimiExternalHooksService);
  const toolCall = optionalInject(ToolCallService);
  if (externalHooks === undefined || toolCall === undefined) return;
  const cwdService = inject(CwdService);
  toolCall.hooks.execute.use(async (input, next) => {
    const cwd = cwdService.cwd;
    if (externalHooks.hasHooksFor("PreToolUse")) {
      const decision = await externalHooks.triggerBlock("PreToolUse", {
        cwd,
        matcherValue: input.call.name,
        signal: input.abortSignal,
        inputData: {
          toolName: input.call.name,
          toolInput: input.call.input,
          toolCallId: input.call.id,
        },
      });
      if (decision?.block) {
        return ToolResultMessage.create({
          toolCallId: input.call.id,
          toolName: input.call.name,
          content: [TextBlock.create({ text: decision.message || decision.reason })],
          isError: true,
        });
      }
    }

    const result = await next(input);
    const outputText = extractText(result.content);
    void externalHooks.trigger(result.isError ? "PostToolUseFailure" : "PostToolUse", {
      cwd,
      matcherValue: input.call.name,
      inputData: {
        toolName: input.call.name,
        toolInput: input.call.input,
        toolCallId: input.call.id,
        ...(result.isError ? { error: outputText } : { toolOutput: outputText }),
      },
    });
    return result;
  });
});

export const useKimiExternalHandleOutputHook = defineSetup(() => {
  const externalHooks = optionalInject(KimiExternalHooksService);
  const loop = optionalInject(AgentLoop);
  const context = optionalInject(Context);
  if (externalHooks === undefined || loop === undefined || context === undefined) return;
  const cwdService = inject(CwdService);
  let stopContinuationUsed = false;
  loop.hooks.handleOutput.use(async (input, next) => {
    await next(input);
    const hasToolCalls = input.response.message.content.some((block) => block.type === "tool_call");
    if (hasToolCalls) {
      stopContinuationUsed = false;
      return;
    }
    if (!stopContinuationUsed && externalHooks.hasHooksFor("Stop")) {
      const decision = await externalHooks.triggerBlock("Stop", {
        cwd: cwdService.cwd,
        signal: input.signal,
        inputData: { stopHookActive: true },
      });
      if (decision?.block) {
        stopContinuationUsed = true;
        context.pending.messages.push(
          UserMessage.create({
            content: [TextBlock.create({ text: decision.message || decision.reason })],
            meta: new MessageMeta().set(SupplementaryField, true),
          }),
        );
      }
    }
  });
});

export const useKimiExternalBatchMessagesHook = defineSetup(() => {
  const externalHooks = optionalInject(KimiExternalHooksService);
  const loop = optionalInject(AgentLoop);
  const context = optionalInject(Context);
  if (externalHooks === undefined || loop === undefined || context === undefined) return;
  const cwdService = inject(CwdService);
  let lastUserPromptHooked: UserMessage | undefined;
  loop.hooks.batchMessages.use(async (history, next) => {
    if (externalHooks.hasHooksFor("UserPromptSubmit")) {
      const messages = [...history, ...context.pending.messages];
      const lastUser = [...messages]
        .reverse()
        .find(
          (msg): msg is UserMessage =>
            msg instanceof UserMessage && !msg.meta?.get(SupplementaryField),
        );
      if (lastUser !== undefined && lastUser !== lastUserPromptHooked) {
        lastUserPromptHooked = lastUser;
        const promptText = extractText(lastUser.content);
        const results = await externalHooks.trigger("UserPromptSubmit", {
          cwd: cwdService.cwd,
          matcherValue: promptText,
          inputData: { prompt: promptText },
        });
        const injected: UserMessage[] = [];
        for (const result of results) {
          const text =
            result.action === "block"
              ? result.message?.trim() || result.reason?.trim() || "Blocked by UserPromptSubmit hook"
              : result.message?.trim() || (!result.structuredOutput ? result.stdout?.trim() : "");
          if (text) {
            injected.push(
              UserMessage.create({
                content: [
                  TextBlock.create({
                    text: `<hook_result hook_event="UserPromptSubmit">\n${text}\n</hook_result>`,
                  }),
                ],
                meta: new MessageMeta().set(SupplementaryField, true),
              }),
            );
          }
        }
        if (injected.length > 0) {
          context.pending.messages.push(...injected);
        }
      }
    }
    return next();
  });
});
