import { inject } from "@harness/di";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, onScopeDispose, shallowRef, watch, type ComputedRef } from "vue";
import { CompactionNoticeStateSyncContract } from "../contract.ts";
import type { CompactionLiveStatus } from "../variants.ts";

const AUTO_COMPACTION_GRACE_MS = 400;

export class UiCompactionNoticeService {
  readonly visibleStatus: ComputedRef<CompactionLiveStatus | undefined>;

  private readonly stateSync = inject(StateSyncClientService).use(CompactionNoticeStateSyncContract);
  private readonly gracePassed = shallowRef(false);
  private graceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    watch(
      () => this.stateSync.status.value,
      (current) => {
        if (this.graceTimer !== undefined) {
          clearTimeout(this.graceTimer);
          this.graceTimer = undefined;
        }
        if (!current || current.state !== "running") {
          this.gracePassed.value = false;
          return;
        }
        if (current.reason === "manual") {
          this.gracePassed.value = true;
          return;
        }
        const remaining = AUTO_COMPACTION_GRACE_MS - (Date.now() - current.startedAt);
        if (remaining <= 0) {
          this.gracePassed.value = true;
          return;
        }
        this.gracePassed.value = false;
        this.graceTimer = setTimeout(() => {
          this.graceTimer = undefined;
          this.gracePassed.value = true;
        }, remaining);
      },
      { immediate: true, flush: "sync" },
    );

    this.visibleStatus = computed(() => {
      const current = this.stateSync.status.value;
      if (!current) return undefined;
      if (current.state === "running") {
        return this.gracePassed.value ? current : undefined;
      }
      return current;
    });

    onScopeDispose(() => {
      if (this.graceTimer !== undefined) {
        clearTimeout(this.graceTimer);
        this.graceTimer = undefined;
      }
    });
  }
}
