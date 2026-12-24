import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { CodexPlanRpcContract, CodexPlanStateSyncContract } from "../contract.ts";
import type { CodexCollaborationMode } from "../service.ts";

export class UiCodexPlanService {
  private readonly planSync = inject(StateSyncClientService).use(CodexPlanStateSyncContract);
  private readonly planRpc = inject(RpcClientService).use(CodexPlanRpcContract);

  readonly mode: ComputedRef<CodexCollaborationMode | undefined> = computed(
    () => this.planSync.mode.value,
  );

  async setMode(mode: CodexCollaborationMode): Promise<void> {
    await this.planRpc.setMode({ mode });
  }
}
