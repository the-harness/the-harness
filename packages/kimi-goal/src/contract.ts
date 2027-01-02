import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { GoalSnapshot } from "./types.ts";

export const KimiGoalStateSyncContract = defineStateSyncContract("kimi-goal", {
  goal: stateSync.value(z.custom<GoalSnapshot | null>()),
});

export const KimiGoalRpcContract = defineRpcContract("kimi-goal", {
  create: rpc.call(
    z.object({
      objective: z.string().min(1),
      completionCriterion: z.string().optional(),
      turnBudget: z.number().int().positive().nullable().optional(),
      tokenBudget: z.number().int().positive().nullable().optional(),
      wallClockBudgetMs: z.number().int().positive().nullable().optional(),
    }),
    z.custom<GoalSnapshot>(),
  ),
  pause: rpc.call(
    z.object({
      reason: z.string().optional(),
    }),
    z.custom<GoalSnapshot | null>(),
  ),
  resume: rpc.call(z.object({}), z.custom<GoalSnapshot | null>()),
  cancel: rpc.call(
    z.object({
      reason: z.string().optional(),
    }),
    z.custom<GoalSnapshot | null>(),
  ),
  updateBudget: rpc.call(
    z.object({
      turnBudget: z.number().int().positive().nullable().optional(),
      tokenBudget: z.number().int().positive().nullable().optional(),
      wallClockBudgetMs: z.number().int().positive().nullable().optional(),
    }),
    z.custom<GoalSnapshot | null>(),
  ),
  status: rpc.call(z.object({}), z.custom<GoalSnapshot | null>()),
});
