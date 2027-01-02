import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { KimiGoalRpcContract, KimiGoalStateSyncContract } from "../contract.ts";
import type { GoalSnapshot } from "../types.ts";

export class UiKimiGoalService {
  private readonly goalSync = inject(StateSyncClientService).use(KimiGoalStateSyncContract);
  private readonly goalRpc = inject(RpcClientService).use(KimiGoalRpcContract);

  readonly goal: ComputedRef<GoalSnapshot | null> = computed(
    () => this.goalSync.goal.value ?? null,
  );

  pauseGoal(reason?: string): Promise<GoalSnapshot | null> {
    return this.goalRpc.pause({ reason });
  }

  resumeGoal(): Promise<GoalSnapshot | null> {
    return this.goalRpc.resume({});
  }

  cancelGoal(reason?: string): Promise<GoalSnapshot | null> {
    return this.goalRpc.cancel({ reason });
  }
}
