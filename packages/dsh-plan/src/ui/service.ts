import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { DshPlanRpcContract, DshPlanStateSyncContract } from "../contract.ts";

export class UiDshPlanService {
  private readonly planSync = inject(StateSyncClientService).use(DshPlanStateSyncContract);
  private readonly planRpc = inject(RpcClientService).use(DshPlanRpcContract);

  readonly active: ComputedRef<boolean | undefined> = computed(
    () => this.planSync.active.value,
  );

  async setActive(active: boolean): Promise<void> {
    await this.planRpc.setActive({ active });
  }
}
