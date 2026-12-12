import { ChatControlService } from "@harness/chat-control";
import { ChatTranscriptService } from "@harness/chat-transcript";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { DshSubagentService } from "@harness/dsh-subagent";
import { TextBlock, UserMessage } from "@harness/llm";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose } from "reactivity";
import { DshGoalService, renderGoalRoundPrompt } from "./service.ts";
import { createCreateGoalTool, createGetGoalTool, createUpdateGoalTool } from "./tools.ts";

export const useDshGoalSlashCommand = defineSetup(() => {
  const slashRegistry = optionalInject(SlashCommandRegistry);
  if (!slashRegistry) return;
  const goal = inject(DshGoalService);
  const command = Object.assign(new BuiltinSlashCommand(), {
    name: "goal",
    description: "Create, pause, resume, or inspect the session goal",
    argumentHint: "[pause|resume|<objective>]",
    execute(args?: string) {
      const arg = (args ?? "").trim();
      const cur = goal.state.value;
      if (arg.toLowerCase() === "pause" && cur) {
        goal.update({
          goalId: cur.goal.id,
          revision: cur.goal.revision,
          action: "pause",
        });
        return undefined;
      }
      if (arg.toLowerCase() === "resume" && cur) {
        goal.update({
          goalId: cur.goal.id,
          revision: cur.goal.revision,
          action: "resume",
        });
        return undefined;
      }
      if (arg.length > 0) {
        goal.create(arg);
        return UserMessage.create({ content: [TextBlock.create({ text: arg })] });
      }
      return undefined;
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
  const transcript = optionalInject(ChatTranscriptService);
  const context = inject(Context);
  const subagents = optionalInject(DshSubagentService);

  context.hooks.batch.use((messages, next) => {
    const batch = next(messages);
    goal.recordBatchMeta(batch);
    return batch;
  });

  let disposed = false;
  onScopeDispose(() => {
    disposed = true;
  });

  chatControl.hooks.runEnd.use((end, next) => {
    next();
    if (disposed) return;

    if (end.stopReason === "aborted") {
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
      if (!transcript || chatControl.isRunning.value) return;
      const nextRound = goal.startNextRound();
      if (!nextRound) {
        goal.inGoalRound = false;
        return;
      }
      goal.inGoalRound = true;
      goal.wrapUpSentInRound = false;
      const prompt = renderGoalRoundPrompt(nextRound.goal, nextRound.round);
      const message = UserMessage.create({ content: [TextBlock.create({ text: prompt })] });
      context.pending.messages.push(message);
      for await (const event of transcript.subscribe()) {
        if (event.type === "run_end") break;
      }
    })().catch(() => {
      goal.inGoalRound = false;
      goal.disarm();
    });
  });
});
