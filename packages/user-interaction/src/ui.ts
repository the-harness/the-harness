import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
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

  readonly active: ComputedRef<ReadonlyMap<string, readonly InteractionEntry[]>> =
    computed(() => {
      const map = new Map<string, readonly InteractionEntry[]>();
      for (const [sessionId, entries] of this.sync.active.items) {
        if (entries.length > 0) map.set(sessionId, entries);
      }
      return map;
    });

  get(sessionId: string): readonly InteractionEntry[] {
    return this.active.value.get(sessionId) ?? [];
  }

  resolve(id: string, result: InteractionResult): Promise<boolean> {
    if (!this.rpc) return Promise.resolve(false);
    return this.rpc.resolve({ id, result });
  }
}
