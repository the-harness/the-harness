import { type DshSpillService, dshTool } from "@harness/dsh-tools";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import {
  ApprovalInteraction,
  type SessionInteractionService,
  type UserInputResponse,
} from "@harness/user-interaction";
import { z } from "zod";
import type { DshPlanService } from "./service.ts";

export function createExitPlanModeTool(
  plan: DshPlanService,
  spill: DshSpillService | undefined,
  interactions: SessionInteractionService | undefined,
) {
  return dshTool({
    name: "exit_plan_mode",
    spill,
    description:
      "Use only in plan mode. Present your plan for the user's review and, on approval, leave plan mode. The user may approve (carry out the plan from your next step) or keep planning — their feedback comes back in the tool result; revise and present again.",
    parameters: z.object({
      plan: z
        .string()
        .describe(
          "The complete plan, as markdown, starting with a # heading that names it.",
        ),
    }),
    async execute(args, ctx) {
      if (!plan.active.value) {
        throw new Error("exit_plan_mode is only available in plan mode");
      }
      if (!/^#\s+\S/.test(args.plan.trim())) {
        throw new Error(
          "exit_plan_mode requires a non-empty markdown plan starting with a # heading",
        );
      }
      if (!interactions) {
        throw new Error(
          "no user-questions channel is available to review the plan; ask the user to switch the session mode instead",
        );
      }

      const result = await interactions.request<UserInputResponse>(
        ApprovalInteraction.create({
          questions: [
            {
              id: "plan-review",
              header: "Plan review",
              question: `Approve this plan and leave plan mode?\n\n${args.plan}`,
              allowCustom: true,
              options: [
                {
                  label: "Approve",
                  description: "Leave plan mode; the plan is carried out from the next step.",
                },
                {
                  label: "Keep planning",
                  description: "Stay in plan mode; feedback goes back to the model.",
                },
              ],
              multiSelect: false,
            },
          ],
        }),
        { signal: ctx.abortSignal, steerSignal: ctx.acceptRelease() },
      );

      if (result.status !== "resolved") {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: "The user dismissed the plan review to reply in their own words; plan mode remains active.",
            }),
          ],
        });
      }

      const firstAnswer = result.data.answers[0];
      if (firstAnswer?.selected[0] === "Approve") {
        plan.setActive(false);
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: "Plan approved — plan mode exited; carry out the plan starting with your next step.",
            }),
          ],
        });
      }

      const feedback = (firstAnswer?.custom ?? "").trim();
      if (!feedback) {
        throw new Error(
          "The user chose to keep planning; revise the plan and present it again.",
        );
      }
      throw new Error(
        `The user chose to keep planning; their feedback: ${feedback}`,
      );
    },
  });
}
