import { ChatSession } from "@harness/chat-session";
import { Context } from "@harness/context";
import { createDescriptor, inject, optionalInject, useServices } from "@harness/di";
import { DshSubagentService } from "@harness/dsh-subagent";
import { dshTool } from "@harness/dsh-tools";
import { TextBlock, UserMessage } from "@harness/llm";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose, shallowRef, type ShallowRef } from "reactivity";
import { z } from "zod";

export const DEFAULT_MAX_GOAL_ROUNDS = 24;
export const DEFAULT_BLOCKED_AFTER_ROUNDS = 3;

export type DshGoalPhase = "active" | "paused" | "blocked" | "complete";
export type DshGoalActivation = "armed" | "disarmed";

export interface DshGoalRecord {
  readonly id: string;
  readonly revision: number;
  readonly objective: string;
  readonly phase: DshGoalPhase;
  readonly roundsStarted: number;
  readonly maxGoalRounds: number;
  readonly blockedReason?: { readonly code: string; readonly message: string };
}

export interface DshGoalSnapshot {
  readonly goal: DshGoalRecord;
  readonly activation: DshGoalActivation;
}

export interface UpdateGoalInput {
  readonly goalId: string;
  readonly revision: number;
  readonly action: "edit" | "pause" | "resume" | "complete" | "blocked";
  readonly objective?: string;
  readonly maxGoalRounds?: number;
  readonly blockedReason?: string;
  readonly fromModel?: boolean;
}

export function buildGoalToolSection(blockedAfter = DEFAULT_BLOCKED_AFTER_ROUNDS): string {
  return `create_goal may infer goal intent from a direct human request in any language. After session resume or fork, an active goal is disarmed: when a human asks to continue or resume in any wording or language, use update_goal action resume to rearm it. Mark complete only when the objective is actually achieved. Mark blocked only after the same blocking condition persists for at least ${blockedAfter} consecutive goal rounds, and report that concrete condition in blocked_reason; difficulty, uncertainty, or useful remaining work is not blocked.`;
}

export const GOAL_TOOL_RETIREMENT =
  "The goal-management tools are no longer available. Their guidance no longer applies.";

export function renderGoalRoundPrompt(goal: DshGoalRecord, round: number): string {
  return `<goal_round>
Objective: ${JSON.stringify(goal.objective)}
Round: ${round}/${goal.maxGoalRounds}

Continue working toward the objective in this same session. Treat the current workspace, tool results, and durable session state as authoritative; inspect them instead of assuming earlier narration is still current. Make concrete progress and verify the result. Before claiming completion, gather evidence that the whole objective is achieved, read the current goal, and mark it complete. If work remains, leave the goal active for the next round. Follow the configured goal-tool policy before reporting a blocker.
</goal_round>`;
}

function renderGoalCompleteNotice(objective: string): string {
  return `<goal_complete>
Objective: ${JSON.stringify(objective)}
The goal is marked complete and this autonomous run is ending. Write the closing message to the user now: state the outcome, summarize what was done and how it was verified, and point to the concrete results (files, commits, or other artifacts). Report only what earlier rounds and tool results in this session actually establish; when a detail is not in the session, say so instead of inventing it. Note anything the user should review or do next. Address the user directly. Do not call any more tools in this run; further work waits for the user's next instruction.
</goal_complete>`;
}

function renderGoalBlockedNotice(objective: string, blockedReason: string): string {
  return `<goal_blocked>
Objective: ${JSON.stringify(objective)}
Blocked: ${JSON.stringify(blockedReason)}
The goal is marked blocked and this autonomous run is ending. Write the closing message to the user now: state what has been completed so far, describe the concrete blocking condition and what you tried, and say exactly what you need from the user to continue. Report only what earlier rounds and tool results in this session actually establish; when a detail is not in the session, say so instead of inventing it. Address the user directly. Do not call any more tools in this run; further work waits for the user's next instruction.
</goal_blocked>`;
}

export interface DshGoalOptions {
  readonly defaultMaxRounds?: number;
  readonly blockedAfterConsecutiveRounds?: number;
}

export class DshGoalService {
  readonly state: ShallowRef<DshGoalSnapshot | null> = shallowRef(null);
  private readonly defaultMaxRounds: number;
  readonly blockedAfterConsecutiveRounds: number;
  inGoalRound = false;
  wrapUpSentInRound = false;

  constructor(options: DshGoalOptions = {}) {
    this.defaultMaxRounds = options.defaultMaxRounds ?? DEFAULT_MAX_GOAL_ROUNDS;
    this.blockedAfterConsecutiveRounds =
      options.blockedAfterConsecutiveRounds ?? DEFAULT_BLOCKED_AFTER_ROUNDS;
  }

  getSnapshot(): { readonly goal: DshGoalRecord | null; readonly activation?: DshGoalActivation } {
    const cur = this.state.value;
    if (!cur) return { goal: null };
    return { goal: cur.goal, activation: cur.activation };
  }

  create(objective: string, maxGoalRounds?: number): DshGoalSnapshot {
    if (this.inGoalRound) {
      throw new Error("this goal operation requires a direct human turn on a top-level agent");
    }
    const maxRounds = maxGoalRounds ?? this.defaultMaxRounds;
    if (!Number.isSafeInteger(maxRounds) || maxRounds <= 0) {
      throw new Error("max_goal_rounds must be a positive safe integer");
    }
    const snap: DshGoalSnapshot = {
      goal: {
        id: crypto.randomUUID(),
        revision: 1,
        objective,
        phase: "active",
        roundsStarted: 0,
        maxGoalRounds: maxRounds,
      },
      activation: "armed",
    };
    this.state.value = snap;
    return snap;
  }

  update(input: UpdateGoalInput): DshGoalSnapshot {
    if (!input.goalId || !Number.isSafeInteger(input.revision) || input.revision <= 0) {
      throw new Error("goal_id must be non-empty and revision must be a positive safe integer");
    }
    const cur = this.state.value;
    if (!cur || cur.goal.id !== input.goalId) {
      throw new Error(`Goal "${input.goalId}" not found.`);
    }
    if (cur.goal.revision !== input.revision) {
      throw new Error(
        `Revision conflict for goal "${input.goalId}": expected ${input.revision}, actual ${cur.goal.revision}.`,
      );
    }

    if (
      this.inGoalRound &&
      (input.action === "edit" || input.action === "pause" || input.action === "resume")
    ) {
      throw new Error("this goal operation requires a direct human turn on a top-level agent");
    }

    let nextGoal: DshGoalRecord = cur.goal;
    let nextActivation: DshGoalActivation = cur.activation;

    switch (input.action) {
      case "edit": {
        const maxRounds = input.maxGoalRounds ?? cur.goal.maxGoalRounds;
        if (!Number.isSafeInteger(maxRounds) || maxRounds <= 0) {
          throw new Error("max_goal_rounds must be a positive safe integer");
        }
        nextGoal = {
          ...cur.goal,
          revision: cur.goal.revision + 1,
          objective: input.objective ?? cur.goal.objective,
          maxGoalRounds: maxRounds,
        };
        break;
      }
      case "pause":
        nextGoal = {
          ...cur.goal,
          revision: cur.goal.revision + 1,
          phase: "paused",
        };
        nextActivation = "disarmed";
        break;
      case "resume":
        if (input.fromModel && cur.goal.phase === "paused") {
          throw new Error("the model cannot resume a paused goal; the user must resume it");
        }
        nextGoal = {
          ...cur.goal,
          revision: cur.goal.revision + 1,
          phase: "active",
          blockedReason: undefined,
        };
        nextActivation = "armed";
        break;
      case "complete":
        nextGoal = {
          ...cur.goal,
          revision: cur.goal.revision + 1,
          phase: "complete",
        };
        nextActivation = "disarmed";
        break;
      case "blocked":
        if (!input.blockedReason?.trim()) {
          throw new Error("blocked_reason is required with action blocked");
        }
        if (cur.goal.roundsStarted < this.blockedAfterConsecutiveRounds) {
          throw new Error(
            `blocked requires at least ${this.blockedAfterConsecutiveRounds} consecutive goal rounds; current round is ${cur.goal.roundsStarted}`,
          );
        }
        nextGoal = {
          ...cur.goal,
          revision: cur.goal.revision + 1,
          phase: "blocked",
          blockedReason: { code: "model-blocked", message: input.blockedReason.trim() },
        };
        nextActivation = "disarmed";
        break;
    }

    const updated: DshGoalSnapshot = { goal: nextGoal, activation: nextActivation };
    this.state.value = updated;
    return updated;
  }

  startNextRound(): { readonly round: number; readonly goal: DshGoalRecord } | undefined {
    const cur = this.state.value;
    if (!cur || cur.goal.phase !== "active" || cur.activation !== "armed") return undefined;
    if (cur.goal.roundsStarted >= cur.goal.maxGoalRounds) {
      this.state.value = {
        goal: {
          ...cur.goal,
          revision: cur.goal.revision + 1,
          phase: "blocked",
          blockedReason: {
            code: "round-limit",
            message: `Goal reached its configured limit of ${cur.goal.maxGoalRounds} rounds.`,
          },
        },
        activation: "disarmed",
      };
      return undefined;
    }
    const nextRound = cur.goal.roundsStarted + 1;
    const nextGoal: DshGoalRecord = {
      ...cur.goal,
      revision: cur.goal.revision + 1,
      roundsStarted: nextRound,
    };
    this.state.value = { goal: nextGoal, activation: "armed" };
    return { round: nextRound, goal: nextGoal };
  }

  disarm(): void {
    const cur = this.state.value;
    if (!cur || cur.activation === "disarmed") return;
    this.state.value = { ...cur, activation: "disarmed" };
  }
}

export function useDshGoal(options: DshGoalOptions = {}): void {
  useServices([createDescriptor(DshGoalService, options)]);
  const goal = inject(DshGoalService);
  const chat = optionalInject(ChatSession);
  const context = inject(Context);
  const toolCall = inject(ToolCallService);
  const subagents = optionalInject(DshSubagentService);
  const slashRegistry = optionalInject(SlashCommandRegistry);

  let disposed = false;
  onScopeDispose(() => {
    disposed = true;
  });

  if (slashRegistry) {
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
  }

  // Only register goal tools and round driver on top-level sessions (not subagents)
  const isSubagent = subagents?.isSubagent ?? false;
  if (isSubagent) return;

  toolCall.useTool(
    dshTool({
      name: "get_goal",
      description:
        "Read the current session goal, including the id and revision that update_goal requires.",
      parameters: z.object({}),
      execute() {
        return [TextBlock.create({ text: JSON.stringify(goal.getSnapshot()) })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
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
      execute(args) {
        const snap = goal.create(args.objective, args.max_goal_rounds);
        return [TextBlock.create({ text: JSON.stringify(snap) })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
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
      execute(args) {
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
        return [TextBlock.create({ text: JSON.stringify(snap) })];
      },
    }),
  );

  // Autonomous goal-round driver
  if (chat) {
    chat.hooks.runEnd.use((end, next) => {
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
        if (chat.status.value.runId !== null) return;
        const nextRound = goal.startNextRound();
        if (!nextRound) {
          goal.inGoalRound = false;
          return;
        }
        goal.inGoalRound = true;
        goal.wrapUpSentInRound = false;
        const prompt = renderGoalRoundPrompt(nextRound.goal, nextRound.round);
        chat.pending.items.push(UserMessage.create({ content: [TextBlock.create({ text: prompt })] }));
        for await (const _ of chat.stream()) {
          // drain stream
        }
      })().catch(() => {
        goal.inGoalRound = false;
        goal.disarm();
      });
    });
  }
}
