import { createDescriptor, inject, useServices } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService } from "@harness/state-sync";
import { KimiGoalRpcContract, KimiGoalStateSyncContract } from "./contract.ts";
import { KimiGoalService } from "./service.ts";
import { useKimiGoalTools } from "./tools.ts";

export * from "./types.ts";
export { KimiGoalRpcContract, KimiGoalStateSyncContract } from "./contract.ts";
export { buildGoalContinuationPrompt, buildGoalReminder, isNearingGoalBudget } from "./prompts.ts";
export { GoalSlashCommand, KimiGoalService } from "./service.ts";
export { useKimiGoalTools } from "./tools.ts";

/** 在会话作用域注册 KimiGoalService 与同步契约。 */
export function useKimiGoalHandlers(): void {
  inject(SessionManager).useSessionSetup(({ id }) => {
    useServices([createDescriptor(KimiGoalService, id)]);
    const goal = inject(KimiGoalService);
    inject(StateSyncServerService).useHandlers(KimiGoalStateSyncContract, {
      goal: () => goal.goalHost,
    });
    inject(RpcServerService).useHandlers(KimiGoalRpcContract, {
      create: (input) => goal.createGoal(input),
      pause: (input) => goal.pauseGoal(input.reason),
      resume: () => goal.resumeGoal({ triggerTurn: true }),
      cancel: (input) => goal.cancelGoal(input.reason),
      updateBudget: (input) => goal.updateBudget(input),
      status: () => goal.goal,
    });
  });
}

/** 在当前 agent 作用域挂载 Goal 工具与轮次钩子。 */
export function useKimiGoal(): KimiGoalService {
  const goal = inject(KimiGoalService);
  useKimiGoalTools();
  goal.mountAgentHooks();
  return goal;
}
