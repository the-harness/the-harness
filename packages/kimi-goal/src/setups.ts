import { AgentLoop, StopField } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import {
  AbortedErrorInfo,
  CacheReadTokensField,
  CacheWriteTokensField,
  InputTokensField,
  OutputTokensField,
  TextBlock,
  UserMessage,
} from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose, watch } from "reactivity";
import { KimiGoalRpcContract, KimiGoalStateSyncContract } from "./contract.ts";
import { KimiGoalService } from "./service.ts";
import {
  createCreateGoalTool,
  createGetGoalTool,
  createSetGoalBudgetTool,
  createUpdateGoalTool,
} from "./tools.ts";
import { GoalSlashCommand } from "./types.ts";

export const useKimiGoalSlashCommand = defineSetup(() => {
  const goal = inject(KimiGoalService);
  const command = new GoalSlashCommand();
  command.execute = (args?: string) => goal.executeSlashCommand(args);
  inject(SlashCommandRegistry).hooks.collect.use((_, next) => [...next(), command]);
});

export const useKimiGoalStateSync = defineSetup(() => {
  const goal = inject(KimiGoalService);
  optionalInject(StateSyncServerService)?.useHandlers(KimiGoalStateSyncContract, {
    goal: () => goal.goalHost,
  });
});

export const useKimiGoalRpc = defineSetup(() => {
  const goal = inject(KimiGoalService);
  optionalInject(RpcServerService)?.useHandlers(KimiGoalRpcContract, {
    create: (input) => goal.createGoal(input),
    pause: (input) => goal.pauseGoal(input.reason),
    resume: () => goal.resumeGoal({ triggerTurn: true }),
    cancel: (input) => goal.cancelGoal(input.reason),
    updateBudget: (input) => goal.updateBudget(input),
    status: () => goal.goal,
  });
});

export const useCreateGoalTool = defineSetup(() => {
  inject(ToolCallService).useTool(createCreateGoalTool(inject(KimiGoalService)));
});

export const useGetGoalTool = defineSetup(() => {
  inject(ToolCallService).useTool(createGetGoalTool(inject(KimiGoalService)));
});

export const useUpdateGoalTool = defineSetup(() => {
  inject(ToolCallService).useTool(createUpdateGoalTool(inject(KimiGoalService)));
});

export const useSetGoalBudgetTool = defineSetup(() => {
  inject(ToolCallService).useTool(createSetGoalBudgetTool(inject(KimiGoalService)));
});

export const useKimiGoalAgentHooks = defineSetup(() => {
  const goal = inject(KimiGoalService);
  const loop = inject(AgentLoop);
  const context = inject(Context);
  const toolCall = optionalInject(ToolCallService);

  const stopWatch = watch(
    () => loop.isRunning.value,
    (running, wasRunning) => {
      if (running && !wasRunning) {
        goal.beginTurn();
      }
    },
  );
  onScopeDispose(stopWatch);

  const control = optionalInject(ChatControlService);
  control?.hooks.idle.use((_, next) => {
    next();
    const stop = context.state.get(StopField);
    goal.handleTurnEnded(
      stop instanceof AbortedErrorInfo
        ? { stopReason: "aborted" }
        : stop !== undefined
          ? { stopReason: "error", error: stop.message }
          : { stopReason: "completed" },
    );
  });

  loop.hooks.prepareMessages.use((history, next) => {
    const visibleCount = history.length + context.pending.length;
    const waitForEnabled = toolCall?.tools.some((t) => t.name === "WaitFor") ?? false;
    const reminder = goal.consumeTurnReminder(visibleCount, waitForEnabled);
    if (reminder) {
      context.pending.push(
        UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${reminder}\n</system-reminder>` })],
          triggersStep: false,
        }),
      );
    }
    return next();
  });

  loop.hooks.handleOutput.use(async ({ response }, next) => {
    await next();
    if (response.usage) {
      const output = response.usage.get(OutputTokensField);
      const processed =
        (response.usage.get(InputTokensField) ?? 0) +
        (response.usage.get(CacheReadTokensField) ?? 0) +
        (response.usage.get(CacheWriteTokensField) ?? 0) +
        (output ?? 0);
      goal.recordTurnTokens(output || processed);
    }
  });
});
