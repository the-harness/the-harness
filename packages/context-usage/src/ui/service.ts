import { inject } from "@harness/di";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { ContextUsageStateSyncContract } from "../contract.ts";
import type { ContextUsage } from "../variants.ts";

export class UiContextUsageService {
  readonly usage: ComputedRef<ContextUsage | undefined>;

  private readonly stateSync = inject(StateSyncClientService).use(ContextUsageStateSyncContract);

  constructor() {
    this.usage = computed(() => this.stateSync.usage.value ?? undefined);
  }
}
