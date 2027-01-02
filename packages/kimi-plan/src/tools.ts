import { kimiTool } from "@harness/kimi-tools";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import {
  ApprovalInteraction,
  type SessionInteractionService,
  type UserInputResponse,
} from "@harness/user-interaction";
import { z } from "zod";
import type { KimiPlanService } from "./service.ts";

const RESERVED_LABELS = new Set(["Approve", "Reject", "Reject and Exit", "Revise"]);

const planOptionSchema = z.object({
  label: z.string().min(1),
  description: z.string(),
});

export function createExitPlanModeTool(
  plan: KimiPlanService,
  interactions: SessionInteractionService | undefined,
) {
  return kimiTool({
    name: "ExitPlanMode",
    description:
      "Submit the completed plan from the active plan file for user approval and exit plan mode.",
    parameters: z
      .object({
        options: z
          .array(planOptionSchema)
          .min(1)
          .max(3)
          .optional()
          .describe("Optional implementation approach choices (2-3) to present with the plan."),
      })
      .strict(),
    async execute(args, ctx) {
      const signal = ctx.abortSignal;
      const acceptRelease = ctx.acceptRelease;
      if (!plan.active.value) {
        throw new Error("ExitPlanMode is only available while plan mode is active.");
      }
      if (args.options) {
        const seen = new Set<string>();
        for (const opt of args.options) {
          if (RESERVED_LABELS.has(opt.label)) {
            throw new Error(`Option label "${opt.label}" is reserved.`);
          }
          if (seen.has(opt.label)) {
            throw new Error(`Duplicate option label "${opt.label}".`);
          }
          seen.add(opt.label);
        }
      }

      const content = plan.readPlanContent().trim();
      if (!content) {
        throw new Error(
          `Plan file is empty. Write your plan to ${plan.planFilePath ?? "the plan file"} before calling ExitPlanMode.`,
        );
      }

      if (!interactions) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: "Plan approval channel is unavailable. Plan mode remains active.",
            }),
          ],
        });
      }

      const approachOptions = args.options && args.options.length >= 2 ? args.options : [];
      const result = await interactions.request<UserInputResponse>(
        ApprovalInteraction.create({
          questions: [
            {
              id: "plan-review",
              header: "Plan review",
              question: `Approve this plan and exit plan mode?\n\n${content}`,
              allowCustom: true,
              multiSelect: false,
              options: [
                ...approachOptions,
                { label: "Approve", description: "Approve the plan and exit plan mode." },
                { label: "Revise", description: "Stay in plan mode and revise the plan." },
                { label: "Reject and Exit", description: "Reject the plan and exit plan mode." },
              ],
            },
          ],
        }),
        { signal, steerSignal: acceptRelease() },
      );

      if (result.status !== "resolved") {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: "Plan approval dismissed. Plan mode remains active.",
            }),
          ],
        });
      }

      const answer = result.data.answers[0];
      const selected = answer?.selected[0];
      const feedback = answer?.custom?.trim();

      if (selected === "Reject and Exit") {
        plan.exit();
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: "Plan rejected by user. Plan mode deactivated.",
            }),
          ],
        });
      }

      if (selected === "Revise" || (feedback && selected !== "Approve")) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: feedback
                ? `User rejected the plan. Feedback: ${feedback}`
                : "User rejected the plan. Revise the plan and call ExitPlanMode again.",
            }),
          ],
        });
      }

      plan.exit();
      const approachSuffix =
        selected && selected !== "Approve" ? `\n\nSelected approach: ${selected}` : "";
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: `Plan approved. Plan mode exited.\n\n${content}${approachSuffix}`,
          }),
        ],
      });
    },
  });
}
