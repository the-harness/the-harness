import { inject } from "@harness/di";
import type { UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, shallowRef, watch, type ComputedRef, type ShallowRef } from "vue";
import {
  ChatControlRpcContract,
  ChatControlStateSyncContract,
} from "./contract.ts";
import type { ChatRunId } from "./types.ts";

export class UiChatControlService {
  readonly runId: ComputedRef<ChatRunId | null>;
  readonly isRunning: ComputedRef<boolean>;
  readonly notice: ShallowRef<string> = shallowRef("");

  private readonly rpc = inject(RpcClientService).use(ChatControlRpcContract);
  private readonly stateSync = inject(StateSyncClientService).use(ChatControlStateSyncContract);

  constructor() {
    this.runId = computed(() => this.stateSync.runId.value ?? null);
    this.isRunning = computed(() => this.runId.value !== null);
    watch(
      () => this.stateSync.notice.value,
      (notice) => {
        if (notice !== undefined) this.notice.value = notice;
      },
    );
  }

  async start(message: UserMessage): Promise<void> {
    if (!this.rpc) return;
    await this.rpc.start(message);
  }

  abort(): void {
    void this.rpc?.abortRun().catch((error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") return;
      this.notice.value = error instanceof Error ? error.message : String(error);
    });
  }

  steer(): void {
    void this.rpc?.steer().catch(() => undefined);
  }
}
