import { kimiTool } from "@harness/kimi-tools";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import type { ToolExecutionContext, ToolOutput } from "@harness/tool-call";
import { z } from "zod";
import type { KimiGoalService } from "./service.ts";
import type { GoalSnapshot } from "./types.ts";

function textResult(ctx: ToolExecutionContext, text: string): ToolOutput {
  return ToolResultMessage.create({
    toolCallId: ctx.callId,
    toolName: ctx.toolName,
    content: [TextBlock.create({ text })],
  });
}

function formatGoalForModel(goal: GoalSnapshot | null): string {
  if (!goal) return JSON.stringify({ goal: null });
  const { goalId: _ignored, ...rest } = goal;
  return JSON.stringify({ goal: rest }, null, 2);
}

function toWallClockMs(
  value: number,
  unit: "milliseconds" | "seconds" | "minutes" | "hours",
): number {
  switch (unit) {
    case "milliseconds":
      return Math.round(value);
    case "seconds":
      return Math.round(value * 1000);
    case "minutes":
      return Math.round(value * 60_000);
    case "hours":
      return Math.round(value * 3_600_000);
  }
}

export function createCreateGoalTool(goalService: KimiGoalService) {
  return kimiTool({
    name: "CreateGoal",
    description:
      "Create and activate a persistent goal for goal mode. Fails if an active or paused goal already exists unless replace=true.",
    parameters: z
      .object({
        objective: z.string().min(1).max(4000).describe("The goal objective."),
        completionCriterion: z
          .string()
          .max(4000)
          .optional()
          .describe("Optional explicit completion criterion."),
        replace: z
          .boolean()
          .optional()
          .describe("Whether to replace an existing non-terminal goal."),
      })
      .strict(),
    execute(input, ctx) {
      const snapshot = goalService.createGoal({
        objective: input.objective,
        completionCriterion: input.completionCriterion,
        replace: input.replace,
      });
      return textResult(ctx, formatGoalForModel(snapshot));
    },
  });
}

export function createGetGoalTool(goalService: KimiGoalService) {
  return kimiTool({
    name: "GetGoal",
    description: "Read the current goal state, progress, and budget limits for this session.",
    parameters: z.object({}).strict(),
    execute(_input, ctx) {
      return textResult(ctx, formatGoalForModel(goalService.goal));
    },
  });
}

export function createUpdateGoalTool(goalService: KimiGoalService) {
  return kimiTool({
    name: "UpdateGoal",
    description:
      "Update the current goal status: 'active' to resume a paused/blocked goal, 'complete' when all requirements and validations pass, or 'blocked' when hitting a genuine impasse.",
    parameters: z
      .object({
        status: z.enum(["active", "complete", "blocked"]),
        reason: z.string().max(1000).optional(),
      })
      .strict(),
    execute(input, ctx) {
      const current = goalService.goal;
      if (!current) {
        return textResult(ctx, `Goal not updated to ${input.status}: no current goal.`);
      }
      if (input.status === "active") {
        const resumed = goalService.resumeGoal();
        return textResult(
          ctx,
          resumed ? "Goal resumed." : "Goal not resumed: no paused or blocked goal.",
        );
      }
      if (input.status === "complete") {
        const completed = goalService.markComplete(input.reason);
        if (!completed) return textResult(ctx, "Goal not completed: no active goal.");
        return textResult(
          ctx,
          [
            "Goal marked complete.",
            `Objective: ${completed.objective}`,
            "Write a concise final message summarizing the completed work and verification results. Do not call more goal tools.",
          ].join("\n"),
        );
      }
      const blocked = goalService.markBlocked(input.reason);
      if (!blocked) return textResult(ctx, "Goal not marked blocked: no active goal.");
      return textResult(
        ctx,
        [
          "Goal marked blocked.",
          `Objective: ${blocked.objective}`,
          "Write a concise final message explaining the concrete blocker and what is needed to unblock it. Do not call more goal tools.",
        ].join("\n"),
      );
    },
  });
}

export function createSetGoalBudgetTool(goalService: KimiGoalService) {
  return kimiTool({
    name: "SetGoalBudget",
    description:
      "Set or update a hard budget limit (turns, tokens, or wall-clock time) for the current goal.",
    parameters: z
      .object({
        value: z.number().positive(),
        unit: z.enum(["turns", "tokens", "milliseconds", "seconds", "minutes", "hours"]),
      })
      .strict(),
    execute(input, ctx) {
      const current = goalService.goal;
      if (!current || current.status === "complete" || current.status === "cancelled") {
        return textResult(ctx, "Cannot set goal budget: no active, paused, or blocked goal.");
      }
      if (input.unit === "turns") {
        const turnBudget = Math.max(1, Math.round(input.value));
        const updated = goalService.updateBudget({ turnBudget });
        return textResult(ctx, formatGoalForModel(updated));
      }
      if (input.unit === "tokens") {
        const tokenBudget = Math.max(1, Math.round(input.value));
        const updated = goalService.updateBudget({ tokenBudget });
        return textResult(ctx, formatGoalForModel(updated));
      }
      const wallClockBudgetMs = toWallClockMs(input.value, input.unit);
      if (wallClockBudgetMs < 1000) {
        return textResult(
          ctx,
          "That wall-clock budget is under 1 second and is not a reasonable goal budget.",
        );
      }
      const updated = goalService.updateBudget({ wallClockBudgetMs });
      return textResult(ctx, formatGoalForModel(updated));
    },
  });
}
