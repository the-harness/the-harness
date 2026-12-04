import { ChatSession } from "@harness/chat-session";
import { Context } from "@harness/context";
import { inject, optionalInject, useServices } from "@harness/di";
import { DshSpillService, dshTool } from "@harness/dsh-tools";
import { TextBlock, UserMessage } from "@harness/llm";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import {
  SessionInteractionService,
  UserInputInteraction,
  type UserInputResponse,
} from "@harness/user-interaction";
import {
  effectScope,
  onScopeDispose,
  shallowRef,
  watchEffect,
  type EffectScope,
  type ShallowRef,
} from "reactivity";
import { z } from "zod";

export const PLAN_POLICY_SECTION = `You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user's conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.

Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.

The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.

Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.

Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.

When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.`;

export const PLAN_POLICY_RETIREMENT =
  "Plan mode is no longer available. Its instructions no longer apply.";
export const PLAN_STATUS_RETIREMENT = "Plan mode is inactive.";

export class DshPlanService {
  private readonly chat = optionalInject(ChatSession);
  private readonly context = inject(Context);

  readonly active: ShallowRef<boolean> = shallowRef(false);
  readonly entered: ShallowRef<boolean> = shallowRef(false);

  setActive(active: boolean, options: { readonly notify?: boolean } = {}): void {
    const prev = this.active.value;
    if (active) this.entered.value = true;
    this.active.value = active;
    if (options.notify && prev !== active) {
      const text = active
        ? "The user switched this session to plan mode."
        : "The user switched this session back to the default mode.";
      const msg = UserMessage.create({ content: [TextBlock.create({ text })] });
      if (this.chat) {
        this.chat.append(msg);
      } else {
        this.context.pending.push(msg);
      }
    }
  }
}

export function useDshPlan(): void {
  useServices([DshPlanService]);
  const plan = inject(DshPlanService);
  const toolCall = inject(ToolCallService);
  const spill = optionalInject(DshSpillService);
  const interactions = optionalInject(SessionInteractionService);
  const slashRegistry = optionalInject(SlashCommandRegistry);

  if (slashRegistry) {
    const command = Object.assign(new BuiltinSlashCommand(), {
      name: "plan",
      description: "Enter or leave plan mode",
      argumentHint: "[off|message]",
      execute(args?: string) {
        const arg = (args ?? "").trim();
        if (arg.toLowerCase() === "off") {
          plan.setActive(false, { notify: true });
          return;
        }
        plan.setActive(true, { notify: true });
      },
    });
    slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
  }

  let toolScope: EffectScope | undefined;
  onScopeDispose(() => {
    toolScope?.stop();
    toolScope = undefined;
  });

  watchEffect(() => {
    if (plan.entered.value && !toolScope) {
      toolScope = effectScope();
      toolScope.run(() => {
        toolCall.useTool(
          dshTool({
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
            async execute(args, { abortSignal: signal, acceptRelease }) {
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
                UserInputInteraction.create({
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
                { signal, steerSignal: acceptRelease() },
              );

              if (result.status !== "resolved") {
                return [
                  TextBlock.create({
                    text: "The user dismissed the plan review to reply in their own words; plan mode remains active.",
                  }),
                ];
              }

              const firstAnswer = result.data.answers[0];
              if (firstAnswer?.selected[0] === "Approve") {
                plan.setActive(false);
                return [
                  TextBlock.create({
                    text: "Plan approved — plan mode exited; carry out the plan starting with your next step.",
                  }),
                ];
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
          }),
        );
      });
    }
  });
}
