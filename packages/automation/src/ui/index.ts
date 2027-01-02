import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed } from "reactivity";
import { AutomationRpcContract, AutomationStateSyncContract } from "../contract.ts";
import type { AutomationRunInfo, AutomationSnapshot } from "../types.ts";

export class UiAutomationService {
  private readonly sync = inject(StateSyncClientService).use(AutomationStateSyncContract);
  private readonly rpc = inject(RpcClientService).use(AutomationRpcContract);

  readonly synced = computed(() => this.sync.items.synced && this.sync.activeRuns.synced);
  readonly items = computed<readonly AutomationSnapshot[]>(() => this.sync.items.items);
  readonly activeRuns = computed<readonly AutomationRunInfo[]>(() => this.sync.activeRuns.items);

  setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.rpc.setEnabled({ id, enabled });
  }

  trigger(id: string, payload?: unknown): Promise<{ readonly runId: string }> {
    return this.rpc.trigger({ id, payload });
  }

  cancelRun(runId: string): Promise<boolean> {
    return this.rpc.cancelRun({ runId });
  }

  resetState(id: string): Promise<void> {
    return this.rpc.resetState({ id });
  }

  listRuns(query?: {
    readonly automationId?: string;
    readonly status?: string;
    readonly beforeStartedAt?: number;
    readonly limit?: number;
  }): Promise<AutomationRunInfo[]> {
    return this.rpc.listRuns(query ?? {});
  }
}
