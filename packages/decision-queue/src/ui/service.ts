import { onServiceInit, optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, ref, shallowRef, type ComputedRef, type Ref } from "vue";
import {
  DecisionQueueRpcContract,
  DecisionQueueStateSyncContract,
  type OrchestratorResult,
} from "../contract.ts";
import type { DecisionEnqueueInput, DecisionItem } from "../types.ts";

interface DecisionQueueRpcClient {
  enqueue(input: DecisionEnqueueInput): Promise<DecisionItem>;
  resolve(input: {
    readonly id: string;
    readonly optionId: string;
    readonly note?: string;
  }): Promise<DecisionItem>;
  startOrchestrator(input?: { readonly workspaceId?: WorkspaceId }): Promise<OrchestratorResult>;
  sendToOrchestrator(input: {
    readonly prompt: string;
    readonly workspaceId?: WorkspaceId;
  }): Promise<OrchestratorResult>;
}

export class UiDecisionQueueService {
  readonly items: ComputedRef<readonly DecisionItem[]>;
  readonly pendingItems: ComputedRef<readonly DecisionItem[]>;
  readonly resolvedItems: ComputedRef<readonly DecisionItem[]>;
  readonly pendingCount: ComputedRef<number>;
  readonly dialogOpen: Ref<boolean> = ref(false);

  private readonly rpc = optionalInject(RpcClientService);
  private readonly stateSync = optionalInject(StateSyncClientService);
  private readonly syncedItems = shallowRef<
    { readonly value: readonly DecisionItem[] | undefined } | undefined
  >(undefined);
  private rpcClient: DecisionQueueRpcClient | undefined;

  constructor() {
    this.items = computed(() => this.syncedItems.value?.value ?? []);
    this.pendingItems = computed(() =>
      this.items.value.filter((item) => item.status === "pending"),
    );
    this.resolvedItems = computed(() =>
      this.items.value.filter((item) => item.status === "resolved"),
    );
    this.pendingCount = computed(() => this.pendingItems.value.length);

    onServiceInit(() => {
      if (this.stateSync) {
        this.syncedItems.value = this.stateSync.use(DecisionQueueStateSyncContract).items;
      }
      if (this.rpc) {
        this.rpcClient = this.rpc.use(
          DecisionQueueRpcContract,
        ) as unknown as DecisionQueueRpcClient;
      }
    });
  }

  openDialog(): void {
    this.dialogOpen.value = true;
  }

  closeDialog(): void {
    this.dialogOpen.value = false;
  }

  toggleDialog(): void {
    this.dialogOpen.value = !this.dialogOpen.value;
  }

  async resolve(id: string, optionId: string, note?: string): Promise<DecisionItem> {
    return await this.getRpcClient().resolve({
      id,
      optionId,
      ...(note !== undefined ? { note } : {}),
    });
  }

  async enqueue(input: DecisionEnqueueInput): Promise<DecisionItem> {
    return await this.getRpcClient().enqueue(input);
  }

  async startOrchestrator(workspaceId?: WorkspaceId): Promise<OrchestratorResult> {
    return await this.getRpcClient().startOrchestrator(
      workspaceId !== undefined ? { workspaceId } : undefined,
    );
  }

  async sendToOrchestrator(prompt: string, workspaceId?: WorkspaceId): Promise<OrchestratorResult> {
    return await this.getRpcClient().sendToOrchestrator({
      prompt,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
  }

  private getRpcClient(): DecisionQueueRpcClient {
    if (!this.rpcClient) {
      if (!this.rpc) {
        throw new Error("RpcClientService is not available in UiDecisionQueueService scope");
      }
      this.rpcClient = this.rpc.use(DecisionQueueRpcContract) as unknown as DecisionQueueRpcClient;
    }
    return this.rpcClient;
  }
}
