import { CurrentScope, inject, type Scope, type ServiceEntries } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient } from "@harness/transport-web/client";
import { computed, onScopeDispose, reactive, watch, type ComputedRef } from "reactivity";
import {
  GatewayRpcContract,
  GatewayStateSyncContract,
  type HarnessCatalog,
} from "../contract.ts";
import type { HarnessMetadata } from "../registry.ts";

export class UiGatewayService {
  private readonly currentScope = inject(CurrentScope);
  private readonly stateSync = inject(StateSyncClientService).use(GatewayStateSyncContract);
  private readonly rpc = inject(RpcClientService).use(GatewayRpcContract);
  private readonly harnessScopes = new Map<string, Scope>();
  private readonly removers = reactive(new Map<string, (harnessId: string) => Promise<void>>());

  readonly catalog: ComputedRef<HarnessCatalog | undefined> = computed(
    () => this.stateSync.catalog.value,
  );
  readonly harnesses: ComputedRef<readonly HarnessMetadata[]> = computed(
    () => this.stateSync.catalog.value?.items ?? [],
  );
  readonly defaultHarnessId: ComputedRef<string | undefined> = computed(
    () => this.stateSync.catalog.value?.defaultHarnessId,
  );

  constructor(private readonly harnessServices: ServiceEntries = []) {
    watch(this.harnesses, (items) => {
      if (!this.stateSync.catalog.synced) return;
      const activeIds = new Set(items.map((item) => item.harnessId));
      for (const [id, scope] of this.harnessScopes) {
        if (!activeIds.has(id)) {
          this.harnessScopes.delete(id);
          void scope.dispose();
        }
      }
    });

    onScopeDispose(() => {
      for (const scope of this.harnessScopes.values()) {
        void scope.dispose();
      }
      this.harnessScopes.clear();
    });
  }

  scope(harnessId: string): Scope {
    const existing = this.harnessScopes.get(harnessId);
    if (existing) return existing;

    const child = this.currentScope.createChild({ id: `harness:${harnessId}` });
    try {
      child.provideAll([
        [TransportClient, WebTransportClient.forHarness(harnessId)],
        RpcClientService,
        StreamClientService,
        StateSyncClientService,
        ...this.harnessServices,
      ]);
    } catch (error) {
      child.dispose();
      throw error;
    }
    this.harnessScopes.set(harnessId, child);
    return child;
  }

  connect(harnessId: string): Promise<void> {
    return this.rpc.connectHarness({ harnessId });
  }

  useRemover(kind: string, remove: (harnessId: string) => Promise<void>): void {
    this.removers.set(kind, remove);
    onScopeDispose(() => {
      if (this.removers.get(kind) === remove) {
        this.removers.delete(kind);
      }
    });
  }

  canRemove(kind: string): boolean {
    return this.removers.has(kind);
  }

  async remove(harnessId: string, kind: string): Promise<void> {
    const fn = this.removers.get(kind);
    if (!fn) throw new Error(`No remover registered for harness kind: ${kind}`);
    await fn(harnessId);
  }
}
