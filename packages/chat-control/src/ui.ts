import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, shallowRef, watch, type ComputedRef } from "vue";
import { ChatControlRpcContract, ChatControlStateSyncContract } from "./contract.ts";

export class UiChatControlService {
  readonly isRunning: ComputedRef<boolean>;
  readonly notice: ComputedRef<string>;

  private readonly rpc = inject(RpcClientService).use(ChatControlRpcContract);
  private readonly stateSync = inject(StateSyncClientService).use(ChatControlStateSyncContract);
  private readonly abortError = shallowRef("");
  private readonly optimisticStopped = shallowRef(false);

  constructor() {
    watch(
      () => this.stateSync.active?.value ?? false,
      (active) => {
        if (!active) this.optimisticStopped.value = false;
      },
      { flush: "sync" },
    );
    this.isRunning = computed(
      () => !this.optimisticStopped.value && (this.stateSync.active?.value ?? false),
    );
    this.notice = computed(() => this.abortError.value || (this.stateSync.notice.value ?? ""));
  }

  abort(): void {
    this.abortError.value = "";
    this.optimisticStopped.value = true;
    void this.rpc.abort().then(
      (aborted) => {
        if (!aborted) this.optimisticStopped.value = false;
      },
      (error: unknown) => {
        this.optimisticStopped.value = false;
        if (error instanceof Error && error.name === "AbortError") return;
        this.abortError.value = error instanceof Error ? error.message : String(error);
      },
    );
  }

  resume(): void {
    this.optimisticStopped.value = false;
    void this.rpc.resume().catch(() => undefined);
  }

  steer(): void {
    void this.rpc.steer().catch(() => undefined);
  }
}
