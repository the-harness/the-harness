import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { KimiPlanRpcContract, KimiPlanStateSyncContract } from "../contract.ts";

export class UiKimiPlanService {
  private readonly planSync = inject(StateSyncClientService).use(KimiPlanStateSyncContract);
  private readonly planRpc = inject(RpcClientService).use(KimiPlanRpcContract);

  readonly active: ComputedRef<boolean | undefined> = computed(
    () => this.planSync.active.value,
  );

  async setActive(active: boolean): Promise<void> {
    await this.planRpc.setActive({ active });
  }
}
