import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { KimiTowerRpcContract, KimiTowerStateSyncContract } from "../contract.ts";
import type { TowerModeState } from "../types.ts";

const DEFAULT_TOWER_MODE: TowerModeState = {
  active: false,
  initialized: false,
  missionCount: 0,
  activeWorkers: 0,
  unreadInbox: 0,
};

export class UiKimiTowerService {
  private readonly towerSync = inject(StateSyncClientService).use(KimiTowerStateSyncContract);
  private readonly towerRpc = inject(RpcClientService).use(KimiTowerRpcContract);

  readonly towerMode: ComputedRef<TowerModeState> = computed(
    () => this.towerSync.mode.value ?? DEFAULT_TOWER_MODE,
  );

  setTowerMode(active: boolean, base?: string): Promise<TowerModeState> {
    return this.towerRpc.setMode({ active, base });
  }

  getTowerStatus(): Promise<string> {
    return this.towerRpc.status();
  }

  toggleMode(): void {
    void this.setTowerMode(!this.towerMode.value.active);
  }
}
