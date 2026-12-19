import {
  CurrentScope,
  inject,
  onServiceInit,
  optionalInject,
  type Scope,
  type ServiceEntries,
} from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { computed, onScopeDispose, reactive, watch, type ComputedRef } from "reactivity";
import {
  GatewayRpcContract,
  GatewayStateSyncContract,
  type HarnessCatalog,
} from "../contract.ts";
import type { SurfaceRole } from "../index.ts";
import type { HarnessMetadata } from "../registry.ts";

export type { SurfaceRole };

export class UiGatewayService {
  private readonly currentScope = inject(CurrentScope);
  private readonly stateSync = inject(StateSyncClientService).use(GatewayStateSyncContract);
  private readonly rpc = inject(RpcClientService).use(GatewayRpcContract);
  private readonly connection = optionalInject(WebTransportConnection);
  private readonly harnessScopes = new Map<string, Scope>();
  private readonly removers = reactive(new Map<string, (harnessId: string) => Promise<void>>());

  readonly role: ComputedRef<SurfaceRole> = computed(() => {
    if (!this.connection) return "owner";
    return this.connection.readyPayload.value?.role === "owner" ? "owner" : "observer";
  });
  readonly connected: ComputedRef<boolean> = computed(
    () => !this.connection || this.connection.status.value === "connected",
  );

  readonly catalog: ComputedRef<HarnessCatalog | undefined> = computed(
    () => this.stateSync.catalog.value,
  );
  readonly harnesses: ComputedRef<readonly HarnessMetadata[]> = computed(
    () => this.stateSync.catalog.value?.items ?? [],
  );
  readonly defaultHarnessId: ComputedRef<string | undefined> = computed(
    () => this.stateSync.catalog.value?.defaultHarnessId,
  );
  private readonly harnessServices: ServiceEntries;

  constructor(harnessServices: ServiceEntries = []) {
    this.harnessServices = harnessServices;
    const idleLocalDefaultId = computed(() => {
      const catalog = this.catalog.value;
      const defaultId = catalog?.defaultHarnessId;
      const meta = defaultId
        ? catalog?.items.find((item) => item.harnessId === defaultId)
        : undefined;
      return meta?.kind === "local" && meta.status === "idle" ? defaultId : undefined;
    });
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
    watch(idleLocalDefaultId, (idleLocalId) => {
      if (idleLocalId) void this.connect(idleLocalId).catch(() => undefined);
    });
    onServiceInit(() => {
      const idleLocalId = idleLocalDefaultId.value;
      if (idleLocalId) void this.connect(idleLocalId).catch(() => undefined);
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
