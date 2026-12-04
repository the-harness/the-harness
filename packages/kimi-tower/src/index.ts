import { createDescriptor, inject, useServices } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService } from "@harness/state-sync";
import { KimiTowerRpcContract, KimiTowerStateSyncContract } from "./contract.ts";
import { KimiTowerService } from "./service.ts";

export * from "./types.ts";
export { KimiTowerRpcContract, KimiTowerStateSyncContract } from "./contract.ts";
export {
  TOWER_MODE_EXIT_REMINDER,
  TOWER_MODE_FULL_REMINDER,
  TOWER_MODE_SPARSE_REMINDER,
  TOWER_WORKER_OVERLAY,
  TOWER_WORKER_PROFILE,
  TOWER_WORKER_TOOLS,
} from "./prompts.ts";
export { TowerStore } from "./store.ts";
export { evaluateMissionGate, selectMissionReview } from "./missionGate.ts";
export { KimiTowerService, TowerSlashCommand } from "./service.ts";

/** 在会话作用域注册 KimiTowerService 与 RPC / StateSync 通道。 */
export function useKimiTowerHandlers(): void {
  inject(SessionManager).useSessionSetup(({ id }) => {
    useServices([createDescriptor(KimiTowerService, id)]);
    const tower = inject(KimiTowerService);
    inject(StateSyncServerService).useHandlers(KimiTowerStateSyncContract, {
      mode: () => tower.modeHost,
    });
    inject(RpcServerService).useHandlers(KimiTowerRpcContract, {
      setMode: (input) => (input.active ? tower.enter(input.base) : Promise.resolve(tower.exit())),
      status: async () => {
        const store = await tower.getStore();
        return store.readStatus("tower", tower.isActive, 20, (aid) => tower.workerStatus(aid));
      },
      teardown: async (input) => {
        const store = await tower.getStore();
        return store.teardown(
          { force: input.force, dryRun: input.dryRun },
          (aid) => tower.isAgentBusy(aid),
        );
      },
    });
  });
}

/** 在当前 agent 作用域挂载 Tower 钩子与按需工具集。 */
export function useKimiTower(): KimiTowerService {
  const tower = inject(KimiTowerService);
  tower.mountAgentHooks();
  return tower;
}
