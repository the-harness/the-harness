import type { Context } from "@harness/context";
import { dshTool } from "@harness/dsh-tools";
import { TextBlock, ToolResultMessage, UserMessage } from "@harness/llm";
import { z } from "zod";
import {
  renderGoalBlockedNotice,
  renderGoalCompleteNotice,
  type DshGoalService,
} from "./service.ts";

export function createGetGoalTool(goal: DshGoalService) {
  return dshTool({
    name: "get_goal",
    description:
      "Read the current session goal, including the id and revision that update_goal requires.",
    parameters: z.object({}),
    execute(_args, ctx) {
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify(goal.state.value ?? { goal: null }) })],
      });
    },
  });
}

export function createCreateGoalTool(goal: DshGoalService) {
  return dshTool({
    name: "create_goal",
    description:
      'Create a persisted goal that keeps this session working across automatic continuation rounds. Use it when the direct human request is a long-running objective, even if the user did not say "goal"; not for single-turn work.',
    parameters: z.object({
      objective: z
        .string()
        .describe("The concrete completion objective inferred from the direct human request."),
      max_goal_rounds: z
        .number()
        .optional()
        .describe("Optional positive safe-integer limit on automatic continuation rounds."),
    }),
    execute(args, ctx) {
      const snap = goal.create(args.objective, args.max_goal_rounds);
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify(snap) })],
      });
    },
  });
}

export function createUpdateGoalTool(goal: DshGoalService, context: Context) {
  return dshTool({
    name: "update_goal",
    description: "Update the current goal.",
    parameters: z.object({
      goal_id: z.string().describe("Exact id returned by get_goal."),
      revision: z.number().describe("Exact positive revision returned by get_goal."),
      action: z
        .enum(["edit", "pause", "resume", "complete", "blocked"])
        .describe(
          "edit, pause, and resume require a direct top-level human request. complete and blocked are also allowed during an automatic continuation of this goal; blocked is rejected before the configured minimum round count.",
        ),
      objective: z.string().optional().describe("Replacement objective; valid only with action edit."),
      max_goal_rounds: z
        .number()
        .optional()
        .describe("Replacement cap; valid only with action edit."),
      blocked_reason: z
        .string()
        .optional()
        .describe(
          "Required only with action blocked: the concrete condition that persisted across rounds and blocks progress.",
        ),
    }),
    execute(args, ctx) {
      const snap = goal.update({
        goalId: args.goal_id,
        revision: args.revision,
        action: args.action,
        objective: args.objective,
        maxGoalRounds: args.max_goal_rounds,
        blockedReason: args.blocked_reason,
        fromModel: true,
      });
      if (goal.inGoalRound && (args.action === "complete" || args.action === "blocked")) {
        goal.wrapUpSentInRound = true;
        const notice =
          args.action === "complete"
            ? renderGoalCompleteNotice(snap.goal.objective)
            : renderGoalBlockedNotice(
                snap.goal.objective,
                snap.goal.blockedReason?.message ?? args.blocked_reason ?? "",
              );
        context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: notice })] }));
      }
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify(snap) })],
      });
    },
  });
}
