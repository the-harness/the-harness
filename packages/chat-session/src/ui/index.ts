import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { inject } from "@harness/di";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import type { InteractionResult } from "@harness/user-interaction/types";
import { computed, shallowRef, watch, type ComputedRef, type ShallowRef } from "vue";
import { ChatRpcContract, ChatStateSyncContract } from "../contract.ts";

export class UiChatService {
  readonly notice: ShallowRef<string> = shallowRef("");

  private readonly agentPresets = inject(UiAgentPresetService);
  private readonly modelSelection = inject(UiModelSelectionService);
  private readonly chatRpc = inject(RpcClientService).use(ChatRpcContract);
  private readonly chatStateSync = inject(StateSyncClientService).use(ChatStateSyncContract);
  private readonly running = computed(() => Boolean(this.chatStateSync.status.value?.runId));
  readonly releasableCallIds: ComputedRef<readonly string[]> = computed(
    () => this.chatStateSync.releasableCallIds.value ?? [],
  );

  readonly sessionId: string;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    watch(
      () => this.chatStateSync.status.value?.notice,
      (notice) => {
        if (notice !== undefined) this.notice.value = notice;
      },
    );
  }

  isRunning(): boolean {
    return this.running.value;
  }

  async resolveInteraction(id: string, result: InteractionResult): Promise<boolean> {
    if (!this.chatRpc) return false;
    return this.chatRpc.resolveInteraction({ id, result });
  }

  acknowledgeStatus(): void {
    void this.chatRpc?.acknowledgeStatus().catch(() => undefined);
  }

  abort(): void {
    void this.chatRpc?.abortRun().catch((error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") return;
      this.notice.value = error instanceof Error ? error.message : String(error);
    });
  }

  async releaseTool(callId: string): Promise<boolean> {
    if (!this.chatRpc) return false;
    return this.chatRpc.releaseTool({ callId });
  }

  async releaseAllTools(): Promise<number> {
    const ids = [...this.releasableCallIds.value];
    if (ids.length === 0) return 0;
    const results = await Promise.all(ids.map((id) => this.releaseTool(id)));
    return results.filter(Boolean).length;
  }

  async startRun(): Promise<void> {
    if (!this.chatRpc) return;
    this.notice.value = "";
    const selection = this.modelSelection.forSession(this.sessionId);
    const preset = this.agentPresets.forSession(this.sessionId).preset.value || undefined;
    await selection.ensureModels();
    try {
      await this.chatRpc.start({
        modelId: selection.selectedModel.value?.id,
        presetId: preset,
        reasoning: selection.reasoning.value ?? null,
      });
    } catch (error) {
      this.notice.value = `Request failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
