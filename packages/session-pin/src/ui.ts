import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { SessionPinRpcContract, SessionPinStateSyncContract } from "./contract.ts";

export * from "./contract.ts";

export class UiSessionPinService {
  private readonly sync = inject(StateSyncClientService).use(SessionPinStateSyncContract);
  private readonly rpc = inject(RpcClientService).use(SessionPinRpcContract);

  readonly pinned: ComputedRef<ReadonlyMap<SessionId, number>> = computed(
    () => this.sync.pinned.items as ReadonlyMap<SessionId, number>,
  );

  pinnedAt(id: SessionId): number | undefined {
    return this.sync.pinned.get(id);
  }

  isPinned(id: SessionId): boolean {
    return this.pinned.value.has(id);
  }

  pin(id: SessionId): void {
    void this.rpc.pin({ id }).catch((error: unknown) => console.error(error));
  }

  unpin(id: SessionId): void {
    void this.rpc.unpin({ id }).catch((error: unknown) => console.error(error));
  }
}
