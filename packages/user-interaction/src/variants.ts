import { brandedSchema } from "@harness/brand/zod";
import type { ToolCallId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export interface UserInputOption {
  readonly label: string;
  readonly description?: string;
}

export interface UserInputQuestion {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly multiSelect?: boolean;
  readonly allowCustom?: boolean;
  readonly secret?: boolean;
  readonly options?: readonly UserInputOption[];
}

const UserInputAnswerSchema = z.object({
  id: z.string(),
  selected: z.array(z.string()).readonly(),
  custom: z.string().regex(/\S/).optional(),
}).readonly();

const UserInputResponseSchema = z.object({
  answers: z.array(UserInputAnswerSchema).readonly(),
}).readonly();

export type UserInputAnswer = z.infer<typeof UserInputAnswerSchema>;
export type UserInputResponse = z.infer<typeof UserInputResponseSchema>;

export type InteractionResult<T = unknown> =
  | { readonly status: "resolved"; readonly data: T }
  | { readonly status: "cancelled"; readonly reason?: string };

export const InteractionResultSchema: z.ZodType<InteractionResult> = z.discriminatedUnion("status", [
  z.object({ status: z.literal("resolved"), data: z.unknown() }),
  z.object({ status: z.literal("cancelled"), reason: z.string().optional() }),
]);

// Extensible base class: all suspended requests requiring human intervention.
export abstract class InteractionRequest extends ExtensibleVariants {
  validateResponse(_data: unknown): boolean {
    return true;
  }
}

@variant("core:interaction:user-input")
export class UserInputInteraction extends InteractionRequest.withFields({
  callId: z.custom<ToolCallId>((v) => typeof v === "string").optional(),
  questions: z.array(z.custom<UserInputQuestion>((v) => typeof v === "object" && v !== null)),
}) {

  override validateResponse(data: unknown): boolean {
    const response = UserInputResponseSchema.safeParse(data);
    if (!response.success || response.data.answers.length !== this.questions.length) return false;

    const answers = new Map(response.data.answers.map((answer) => [answer.id, answer]));
    if (answers.size !== this.questions.length) return false;

    return this.questions.every((question) => {
      const answer = answers.get(question.id);
      if (!answer) return false;

      const options = question.options ?? [];
      const { selected, custom } = answer;
      if (custom !== undefined && options.length > 0 && !question.allowCustom) return false;

      const count = selected.length + Number(custom !== undefined);
      return count > 0 && (question.multiSelect || count === 1) &&
        new Set(selected).size === selected.length &&
        selected.every((label) => options.some((option) => option.label === label));
    });
  }
}

@variant("core:interaction:approval")
export class ApprovalInteraction extends UserInputInteraction {}

export interface InteractionEntry {
  readonly id: string;
  readonly sessionId: SessionId;
  readonly request: InteractionRequest;
  readonly createdAt: number;
}

export const interactionEntrySchema = z.object({
  id: z.string(),
  sessionId: brandedSchema<SessionId>(z.string()),
  request: InteractionRequest.schema(),
  createdAt: z.number(),
});

export const InteractionStateSyncContract = defineStateSyncContract("interaction", {
  active: stateSync.record(z.array(interactionEntrySchema).readonly()),
});

export const InteractionRpcContract = defineRpcContract("interaction", {
  resolve: rpc.call(
    z.object({ id: z.string(), result: InteractionResultSchema }),
    z.boolean(),
  ),
});
