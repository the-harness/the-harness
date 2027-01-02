import { AllAccessCapabilities } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import { inject, onServiceInit, optionalInject, OrderedMap } from "@harness/di";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService, type StateSyncClient } from "@harness/state-sync";
import { ExtensibleVariants } from "@harness/variants";
import {
  computed,
  effectScope,
  getCurrentScope,
  onScopeDispose,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
} from "reactivity";
import type { Component } from "vue";
import { ShareRpcContract, ShareStateSyncContract } from "./contract.ts";
import {
  ShareAccessPrincipal,
  type CreatedShare,
  type CreateShareInput,
  type ShareId,
  type ShareRecord,
  type UpdateShareInput,
} from "./types.ts";

export interface ShareTransportProps {
  readonly share: ShareRecord;
  readonly secret: string;
}

// Extensible interface: share transport/serving methods (e.g. host, cloudflared, p2p) registered via UiShareService.useTransport().
export interface ShareTransport {
  readonly id: string;
  readonly label: string;
  readonly component: Component<ShareTransportProps>;
  readonly settingsComponent?: Component;
}

export interface ShareDialogTarget {
  readonly sessionId: SessionId;
  readonly label?: string;
}

export class UiShareService {
  private readonly rpcService = inject(RpcClientService);
  private readonly stateSyncService = inject(StateSyncClientService);
  private readonly access = optionalInject(UiAccessService);

  private readonly transportMap = new OrderedMap<string, ShareTransport>();
  private readonly stateSync = shallowRef<
    StateSyncClient<typeof ShareStateSyncContract> | undefined
  >(undefined);
  private readonly dialogTargetRef = shallowRef<ShareDialogTarget | undefined>(undefined);
  private rpcClient: RpcClient<typeof ShareRpcContract.endpoints> | undefined;
  private syncScope: ReturnType<typeof effectScope> | undefined;

  readonly shares: ComputedRef<readonly ShareRecord[]> = computed(
    () => this.stateSync.value?.items.items ?? [],
  );
  readonly transports: ComputedRef<readonly ShareTransport[]> = computed(() => [
    ...this.transportMap.values(),
  ]);
  readonly dialogTarget: Readonly<Ref<ShareDialogTarget | undefined>> = this.dialogTargetRef;
  readonly canManage: ComputedRef<boolean> = computed(() => {
    if (!this.access) return true;
    const principal = this.access.authority.value.principal;
    return (
      !ExtensibleVariants.isFallback(principal) &&
      !(principal instanceof ShareAccessPrincipal) &&
      this.access.can(AllAccessCapabilities.create())
    );
  });

  constructor() {
    let stopCanManage: (() => void) | undefined;
    onScopeDispose(() => {
      stopCanManage?.();
      stopCanManage = undefined;
      this.stopSync();
    });
    onServiceInit(() => {
      stopCanManage = watch(
        () => this.canManage.value,
        (allowed) => {
          if (allowed) this.startSync();
          else this.stopSync();
        },
        { immediate: true },
      );
    });
  }

  useTransport(transport: ShareTransport): void {
    if (!getCurrentScope()?.active) {
      throw new Error("UiShareService.useTransport() requires an active EffectScope");
    }
    this.transportMap.set(transport.id, transport);
  }

  private startSync(): void {
    if (this.syncScope || !this.canManage.value) return;
    const scope = effectScope();
    this.syncScope = scope;
    scope.run(() => {
      this.stateSync.value = this.stateSyncService.use(ShareStateSyncContract);
      this.rpcClient = this.rpcService.use(ShareRpcContract);
    });
  }

  private stopSync(): void {
    this.syncScope?.stop();
    this.syncScope = undefined;
    this.stateSync.value = undefined;
    this.rpcClient = undefined;
  }

  openDialog(target: ShareDialogTarget): void {
    if (!this.canManage.value) return;
    this.dialogTargetRef.value = target;
  }

  closeDialog(): void {
    this.dialogTargetRef.value = undefined;
  }

  async create(input: CreateShareInput): Promise<CreatedShare> {
    if (!this.rpcClient) throw new Error("Share RPC client is not initialized.");
    return this.rpcClient.create(input);
  }

  async update(input: UpdateShareInput): Promise<ShareRecord | undefined> {
    if (!this.rpcClient) throw new Error("Share RPC client is not initialized.");
    return this.rpcClient.update(input);
  }

  async revoke(id: ShareId): Promise<boolean> {
    if (!this.rpcClient) throw new Error("Share RPC client is not initialized.");
    return this.rpcClient.revoke({ id });
  }
}

export { default as ShareDialog } from "./ui/ShareDialog.vue";
export { default as SharedLinksSettingsPanel } from "./ui/SharedLinksSettingsPanel.vue";
