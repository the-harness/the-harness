import { TextBlock, ToolResultMessage } from "@harness/llm";
import {
  type SessionInteractionService,
  UserInputInteraction,
  type UserInputResponse,
} from "@harness/user-interaction";
import { z } from "zod";
import { dshTool } from "@harness/dsh-tool";

const SKIPPED_ANSWER_GUIDANCE =
  "An answer item with empty selected and no custom means the user skipped that question: continue without it, do not ask it again, and do not treat the skip as permission.";

export const askUserQuestionParameters = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().describe("Stable id for this question; echoed in the answer."),
        question: z.string().describe("The specific question to ask the user."),
        header: z
          .string()
          .optional()
          .describe('Optional short heading for the question, such as "Confirm" or "Choose Mode".'),
        options: z
          .array(
            z.object({
              label: z.string().describe("Short user-facing option label."),
              description: z
                .string()
                .optional()
                .describe("One sentence explaining the tradeoff or impact."),
            }),
          )
          .optional()
          .describe(
            'Optional choices to show the user. If you recommend one, put it first and append "(Recommended)" to that label.',
          ),
        multi_select: z
          .boolean()
          .optional()
          .describe("Whether the user may select more than one option. Defaults to false."),
      }),
    )
    .describe("Questions to ask the user before continuing."),
});

export function createAskUserQuestionTool(interactions: SessionInteractionService | undefined) {
  return dshTool({
      name: "ask_user_question",
      description: `Ask the user a concise question when you need confirmation, a choice, or missing information before proceeding. ${SKIPPED_ANSWER_GUIDANCE}`,
      parameters: askUserQuestionParameters,
      async execute(args, ctx) {
        if (!interactions) {
          throw new Error(
            "The connected client does not support interactive questions. Ask the user directly in your text response instead.",
          );
        }

        const result = await interactions.request<UserInputResponse>(
          UserInputInteraction.create({
            questions: args.questions.map((q) => ({
              id: q.id,
              question: q.question,
              header: q.header,
              allowCustom: true,
              options: (q.options ?? []).map((o) => ({
                label: o.label,
                description: o.description,
              })),
              multiSelect: q.multi_select,
            })),
          }),
          { signal: ctx.abortSignal, steerSignal: ctx.acceptRelease() },
        );

        if (result.status !== "resolved") {
          return ToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: ctx.toolName,
            content: [
              TextBlock.create({
                text: JSON.stringify({
                  answers: args.questions.map((q) => ({ id: q.id, selected: [] })),
                }),
              }),
            ],
          });
        }

        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: JSON.stringify({ answers: result.data.answers }) })],
        });
      },
    });
}
