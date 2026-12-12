import { inject, optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { ToolCallRpcContract, ToolCallStateSyncContract } from "../contract.ts";

export class UiToolCallService {
  private readonly rpc = inject(RpcClientService).use(ToolCallRpcContract);
  private readonly releasableState = optionalInject(StateSyncClientService)?.use(
    ToolCallStateSyncContract,
  ).releasableCallIds;

  readonly releasableCallIds: ComputedRef<readonly string[]> = computed(
    () => this.releasableState?.value ?? [],
  );

  async release(callId: string): Promise<boolean> {
    return this.rpc.release({ callId });
  }

  async releaseAll(): Promise<number> {
    const ids = [...this.releasableCallIds.value];
    if (ids.length === 0) return 0;
    const results = await Promise.all(ids.map((id) => this.release(id)));
    return results.filter(Boolean).length;
  }
}
