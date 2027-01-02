import { Context, ContextState } from "@harness/context";
import { optionalInject } from "@harness/di";
import { computed, shallowRef, type ComputedRef } from "reactivity";
import { z } from "zod";

const DshGoalSnapshotSchema = z.object({
  goal: z.object({
    id: z.string(),
    revision: z.number(),
    objective: z.string(),
    phase: z.enum(["active", "paused", "blocked", "complete"]),
    roundsStarted: z.number(),
    maxGoalRounds: z.number(),
    blockedReason: z.object({ code: z.string(), message: z.string() }).optional(),
  }),
  activation: z.enum(["armed", "disarmed"]),
});

export const DshGoalStateField = ContextState.defineField(
  "dsh:goal:state",
  DshGoalSnapshotSchema.nullable(),
);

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

export function renderGoalCompleteNotice(objective: string): string {
  return `<goal_complete>
Objective: ${JSON.stringify(objective)}
The goal is marked complete and this autonomous run is ending. Write the closing message to the user now: state the outcome, summarize what was done and how it was verified, and point to the concrete results (files, commits, or other artifacts). Report only what earlier rounds and tool results in this session actually establish; when a detail is not in the session, say so instead of inventing it. Note anything the user should review or do next. Address the user directly. Do not call any more tools in this run; further work waits for the user's next instruction.
</goal_complete>`;
}

export function renderGoalBlockedNotice(objective: string, blockedReason: string): string {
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
  private readonly context = optionalInject(Context);
  private readonly fallback = shallowRef<DshGoalSnapshot | null>(null);
  readonly state: ComputedRef<DshGoalSnapshot | null> = computed(() =>
    this.context ? (this.context.state.get(DshGoalStateField) ?? null) : this.fallback.value,
  );
  private readonly defaultMaxRounds: number;
  readonly blockedAfterConsecutiveRounds: number;
  inGoalRound = false;
  wrapUpSentInRound = false;

  constructor(options: DshGoalOptions = {}) {
    this.defaultMaxRounds = options.defaultMaxRounds ?? DEFAULT_MAX_GOAL_ROUNDS;
    this.blockedAfterConsecutiveRounds =
      options.blockedAfterConsecutiveRounds ?? DEFAULT_BLOCKED_AFTER_ROUNDS;
  }

  private setState(snapshot: DshGoalSnapshot): void {
    if (this.context) this.context.state.set(DshGoalStateField, snapshot);
    else this.fallback.value = snapshot;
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
    this.setState(snap);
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
    this.setState(updated);
    return updated;
  }

  startNextRound(): { readonly round: number; readonly goal: DshGoalRecord } | undefined {
    const cur = this.state.value;
    if (!cur || cur.goal.phase !== "active" || cur.activation !== "armed") return undefined;
    if (cur.goal.roundsStarted >= cur.goal.maxGoalRounds) {
      this.setState({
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
      });
      return undefined;
    }
    const nextRound = cur.goal.roundsStarted + 1;
    const nextGoal: DshGoalRecord = {
      ...cur.goal,
      revision: cur.goal.revision + 1,
      roundsStarted: nextRound,
    };
    this.setState({ goal: nextGoal, activation: "armed" });
    return { round: nextRound, goal: nextGoal };
  }

  disarm(): void {
    const cur = this.state.value;
    if (!cur || cur.activation === "disarmed") return;
    this.setState({ ...cur, activation: "disarmed" });
  }
}
