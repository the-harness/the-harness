import { inject } from "@harness/di";
import { StreamClientService } from "@harness/stream";
import { onScopeDispose, ref, shallowRef } from "vue";
import { TrajectoryStreamContract } from "./contract.ts";
import type { TrajectoryRecord, TrajectoryRequestDetails } from "./types.ts";

export class UiTrajectoryService {
  private readonly stream = inject(StreamClientService).use(TrajectoryStreamContract);

  readonly records = shallowRef<readonly TrajectoryRecord[]>([]);
  readonly requests = shallowRef<readonly TrajectoryRequestDetails[]>([]);
  readonly loading = ref(false);
  readonly error = shallowRef<unknown | null>(null);

  private activeController: AbortController | null = null;

  constructor() {
    onScopeDispose(() => {
      this.stop();
    });
  }

  start(): () => void {
    if (this.activeController) return () => {};
    const controller = new AbortController();
    this.activeController = controller;
    this.loading.value = this.records.value.length === 0;
    this.error.value = null;

    void (async () => {
      try {
        for await (const snapshot of this.stream.subscribe(undefined, controller.signal)) {
          if (controller.signal.aborted) break;
          this.records.value = snapshot.records;
          this.requests.value = snapshot.requests;
          this.loading.value = false;
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          this.error.value = err;
          this.loading.value = false;
        }
      } finally {
        if (this.activeController === controller) {
          this.activeController = null;
        }
      }
    })();

    return () => {
      if (this.activeController === controller) {
        this.stop();
      }
    };
  }

  stop(): void {
    this.activeController?.abort();
    this.activeController = null;
  }
}

export { default as TrajectoryPanel } from "./ui/TrajectoryPanel.vue";
export { default as TrajectoryView } from "./ui/components/TrajectoryView.vue";
