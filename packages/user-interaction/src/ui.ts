import { brand } from "@harness/brand";
import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "reactivity";
import {
  InteractionRpcContract,
  InteractionStateSyncContract,
  type InteractionEntry,
  type InteractionResult,
} from "./variants.ts";

export * from "./variants.ts";
export { default as AskUserCard } from "./AskUserCard.vue";

export class UiInteractionService {
  private readonly rpc = inject(RpcClientService).use(InteractionRpcContract);
  private readonly sync = inject(StateSyncClientService).use(
    InteractionStateSyncContract,
  );

  readonly active: ComputedRef<ReadonlyMap<SessionId, readonly InteractionEntry[]>> =
    computed(() => {
      const map = new Map<SessionId, readonly InteractionEntry[]>();
      for (const [sessionId, entries] of this.sync.active.items) {
        if (entries.length > 0) map.set(brand<SessionId>(sessionId), entries);
      }
      return map;
    });

  get(sessionId: SessionId): readonly InteractionEntry[] {
    return this.active.value.get(sessionId) ?? [];
  }

  resolve(id: string, result: InteractionResult): Promise<boolean> {
    if (!this.rpc) return Promise.resolve(false);
    return this.rpc.resolve({ id, result });
  }
}
