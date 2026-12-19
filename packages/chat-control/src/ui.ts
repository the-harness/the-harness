import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, shallowRef, type ComputedRef } from "vue";
import { ChatControlRpcContract, ChatControlStateSyncContract } from "./contract.ts";

export class UiChatControlService {
  readonly isRunning: ComputedRef<boolean>;
  readonly notice: ComputedRef<string>;

  private readonly rpc = inject(RpcClientService).use(ChatControlRpcContract);
  private readonly stateSync = inject(StateSyncClientService).use(ChatControlStateSyncContract);
  private readonly abortError = shallowRef("");

  constructor() {
    this.isRunning = computed(() => this.stateSync.active?.value ?? false);
    this.notice = computed(() => this.abortError.value || (this.stateSync.notice.value ?? ""));
  }

  abort(): void {
    this.abortError.value = "";
    void this.rpc.abort().catch((error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") return;
      this.abortError.value = error instanceof Error ? error.message : String(error);
    });
  }

  resume(): void {
    void this.rpc.resume().catch(() => undefined);
  }

  steer(): void {
    void this.rpc.steer().catch(() => undefined);
  }
}
