// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { TextBlock, ToolResultMessage } from "@harness/llm";
import {
  type SessionInteractionService,
  UserInputInteraction,
  type InteractionResult,
  type UserInputResponse,
} from "@harness/user-interaction";
import { z } from "zod";
import type { ToolExecutionContext } from "@harness/tool-call";
import { kimiTool } from "./tool.ts";

const ASK_USER_QUESTION_DESCRIPTION = [
  "Use this tool when you need to ask the user questions with structured options during execution. This allows you to:",
  "1. Collect user preferences or requirements before proceeding",
  "2. Resolve ambiguous or underspecified instructions",
  "3. Let the user decide between implementation approaches as you work",
  "4. Present concrete options when multiple valid directions exist",
  "",
  "**When NOT to use:**",
  "- When you can infer the answer from context — be decisive and proceed",
  "- Trivial decisions that don't materially affect the outcome",
  "",
  "Overusing this tool interrupts the user's flow. Only use it when the user's input genuinely changes your next action.",
  "",
  "**Usage notes:**",
  "- Question texts must be unique across the call, and option labels must be unique within each question",
  "- Group related questions into one call to minimize interruptions",
  "- List a recommended option first",
  "- The result is JSON with an `answers` object keyed by question text; each value is the chosen option's label (comma-separated labels for multi_select, or the user's own words if they picked \"Other\"); if `answers` is empty and a `note` says the user dismissed it, they chose not to answer — do not treat this as selecting the recommended option; decide based on context and do not re-ask the same question",
  "",
].join("\n");

const QUESTION_UNIQUENESS_MESSAGE =
  "Question texts must be unique across questions, and option labels must be unique within each question.";

const QUESTION_DISMISSED_MESSAGE = "User dismissed the question without answering.";

const QUESTION_UNSUPPORTED_MESSAGE =
  "The connected client does not support interactive questions. Do NOT call this tool again. Ask the user directly in your text response instead.";

const questionOptionSchema = z.object({
  label: z
    .string()
    .min(1)
    .describe("Concise display text (1-5 words). If recommended, append '(Recommended)'."),
  description: z
    .string()
    .optional()
    .describe("Brief explanation of trade-offs or implications."),
});

const questionItemSchema = z.object({
  question: z.string().min(1).describe("A specific, actionable question. End with '?'."),
  header: z
    .string()
    .optional()
    .describe("Short category tag (max 12 chars, e.g. 'Auth', 'Style')."),
  options: z
    .array(questionOptionSchema)
    .min(2)
    .max(4)
    .describe(
      "2-4 meaningful, distinct options. Do NOT include an 'Other' option — the system adds one automatically.",
    ),
  multi_select: z
    .boolean()
    .optional()
    .describe("Whether the user can select multiple options."),
});

export const askUserQuestionParameters = z.object({
  questions: z
    .array(questionItemSchema)
    .min(1)
    .max(4)
    .describe("The questions to ask the user (1-4 questions)."),
});

type KimiQuestion = z.infer<typeof questionItemSchema>;

function uniquenessError(questions: readonly KimiQuestion[]): string | undefined {
  const texts = new Set<string>();
  for (const question of questions) {
    if (texts.has(question.question)) {
      return `Invalid questions: duplicate question text ${JSON.stringify(question.question)}. ${QUESTION_UNIQUENESS_MESSAGE} Rephrase the duplicates and call the tool again.`;
    }
    texts.add(question.question);
    const labels = new Set<string>();
    for (const option of question.options) {
      if (labels.has(option.label)) {
        return `Invalid questions: duplicate option label ${JSON.stringify(option.label)} in question ${JSON.stringify(question.question)}. ${QUESTION_UNIQUENESS_MESSAGE} Rephrase the duplicates and call the tool again.`;
      }
      labels.add(option.label);
    }
  }
  return undefined;
}

function dismissedResult(ctx: ToolExecutionContext): ToolResultMessage {
  return ToolResultMessage.create({
    toolCallId: ctx.callId,
    toolName: ctx.toolName,
    content: [
      TextBlock.create({
        text: JSON.stringify({ answers: {}, note: QUESTION_DISMISSED_MESSAGE }),
      }),
    ],
  });
}

function answersByQuestion(
  questions: readonly KimiQuestion[],
  response: UserInputResponse,
): Record<string, string> {
  const byId = new Map(response.answers.map((answer) => [answer.id, answer]));
  const answers: Record<string, string> = {};
  for (let index = 0; index < questions.length; index++) {
    const question = questions[index]!;
    const answer = byId.get(`q${index + 1}`);
    if (answer === undefined) continue;
    const values = [...answer.selected];
    if (answer.custom !== undefined && answer.custom.length > 0) values.push(answer.custom);
    if (values.length === 0) continue;
    answers[question.question] = values.join(", ");
  }
  return answers;
}

export function createAskUserQuestionTool(interaction: SessionInteractionService | undefined) {
  return kimiTool({
    name: "AskUserQuestion",
    description: ASK_USER_QUESTION_DESCRIPTION,
    parameters: askUserQuestionParameters,
    async execute(args, ctx) {
      const invalid = uniquenessError(args.questions);
      if (invalid !== undefined) throw new Error(invalid);
      if (interaction === undefined) throw new Error(QUESTION_UNSUPPORTED_MESSAGE);

      let result: InteractionResult<UserInputResponse>;
      try {
        result = await interaction.request<UserInputResponse>(
          UserInputInteraction.create({
            callId: ctx.callId,
            questions: args.questions.map((question, index) => ({
              id: `q${index + 1}`,
              header: question.header ?? "",
              question: question.question,
              multiSelect: question.multi_select ?? false,
              allowCustom: true,
              options: question.options.map((option) => ({
                label: option.label,
                description: option.description ?? "",
              })),
            })),
          }),
          { signal: ctx.abortSignal, steerSignal: ctx.acceptRelease() },
        );
      } catch {
        ctx.abortSignal.throwIfAborted();
        return dismissedResult(ctx);
      }

      if (result.status === "cancelled") {
        ctx.abortSignal.throwIfAborted();
        return dismissedResult(ctx);
      }

      const answers = answersByQuestion(args.questions, result.data);
      if (Object.keys(answers).length === 0) return dismissedResult(ctx);
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: JSON.stringify({ answers }) })],
      });
    },
  });
}
