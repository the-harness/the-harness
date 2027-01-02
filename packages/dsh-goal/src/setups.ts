import { StopField } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { ChatQueueService } from "@harness/chat-queue";
import { NoticeMessage } from "@harness/chat-transcript";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { DshSubagentService } from "@harness/dsh-subagent";
import { AbortedErrorInfo, TextBlock, UserMessage } from "@harness/llm";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose } from "reactivity";
import { DshGoalService, renderGoalRoundPrompt } from "./service.ts";
import { createCreateGoalTool, createGetGoalTool, createUpdateGoalTool } from "./tools.ts";

export const useDshGoalSlashCommand = defineSetup(() => {
  const slashRegistry = optionalInject(SlashCommandRegistry);
  if (!slashRegistry) return;
  const goal = inject(DshGoalService);
  const queue = optionalInject(ChatQueueService);
  const context = optionalInject(Context);
  const notify = (text: string, severity?: "info" | "success" | "warning" | "error") => {
    context?.pending.push(NoticeMessage.create({ text, severity }));
  };
  const command = BuiltinSlashCommand.create({
    name: "goal",
    description: "Create, pause, resume, or inspect the session goal",
    argumentHint: "[status|pause|resume|<objective>]",
    async execute(args?: string) {
      const arg = (args ?? "").trim();
      const lower = arg.toLowerCase();
      const cur = goal.state.value;
      if (arg.length === 0 || lower === "status") {
        notify(
          cur
            ? `Goal (${cur.goal.phase}): ${cur.goal.objective}`
            : "No active goal. Use /goal <objective> to start.",
        );
        return;
      }
      if (lower === "pause") {
        if (!cur) {
          notify("No active goal.", "warning");
          return;
        }
        goal.update({
          goalId: cur.goal.id,
          revision: cur.goal.revision,
          action: "pause",
        });
        notify("Goal paused");
        return;
      }
      if (lower === "resume") {
        if (!cur) {
          notify("No active goal.", "warning");
          return;
        }
        goal.update({
          goalId: cur.goal.id,
          revision: cur.goal.revision,
          action: "resume",
        });
        notify("Goal resumed");
        return;
      }
      await queue?.hooks.validateSubmit.run(undefined, () => undefined);
      goal.create(arg);
      await queue?.submit({
        message: UserMessage.create({ content: [TextBlock.create({ text: arg })] }),
      });
    },
  });
  slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
});

export const useGetGoalTool = defineSetup(() => {
  if (optionalInject(DshSubagentService)?.isSubagent) return;
  inject(ToolCallService).useTool(createGetGoalTool(inject(DshGoalService)));
});

export const useCreateGoalTool = defineSetup(() => {
  if (optionalInject(DshSubagentService)?.isSubagent) return;
  inject(ToolCallService).useTool(createCreateGoalTool(inject(DshGoalService)));
});

export const useUpdateGoalTool = defineSetup(() => {
  if (optionalInject(DshSubagentService)?.isSubagent) return;
  inject(ToolCallService).useTool(createUpdateGoalTool(inject(DshGoalService), inject(Context)));
});

export const useDshGoalRoundDriver = defineSetup(() => {
  if (optionalInject(DshSubagentService)?.isSubagent) return;
  const chatControl = optionalInject(ChatControlService);
  if (!chatControl) return;
  const goal = inject(DshGoalService);
  const context = inject(Context);
  const subagents = optionalInject(DshSubagentService);

  let disposed = false;
  const scopeAbort = new AbortController();
  onScopeDispose(() => {
    disposed = true;
    scopeAbort.abort();
  });

  chatControl.hooks.idle.use((_, next) => {
    next();
    if (disposed) return;

    if (context.state.get(StopField) instanceof AbortedErrorInfo) {
      goal.inGoalRound = false;
      goal.wrapUpSentInRound = false;
      goal.disarm();
      return;
    }

    if (goal.wrapUpSentInRound) {
      goal.inGoalRound = false;
      goal.wrapUpSentInRound = false;
      return;
    }

    const cur = goal.state.value;
    if (!cur || cur.goal.phase !== "active" || cur.activation !== "armed") {
      goal.inGoalRound = false;
      return;
    }

    void (async () => {
      await new Promise<void>((r) => setTimeout(r, 0));
      if (subagents) await subagents.waitForTreeWork();
      if (disposed) return;
      if (chatControl.isRunning.value) return;
      const nextRound = goal.startNextRound();
      if (!nextRound) {
        goal.inGoalRound = false;
        return;
      }
      goal.inGoalRound = true;
      goal.wrapUpSentInRound = false;
      const prompt = renderGoalRoundPrompt(nextRound.goal, nextRound.round);
      const idle = chatControl.waitForIdle(scopeAbort.signal);
      context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: prompt })] }));
      await idle;
    })().catch(() => {
      goal.inGoalRound = false;
      goal.disarm();
    });
  });
});
