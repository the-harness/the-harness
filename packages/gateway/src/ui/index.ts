import { AccessScope, type AccessAuthority } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import {
  createDescriptor,
  CurrentScope,
  Descriptor,
  inject,
  onServiceInit,
  optionalInject,
  type Scope,
  type ServiceEntries,
  type ServiceEntry,
} from "@harness/di";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import {
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
  type TransportResource,
} from "@harness/transport";
import {
  computed,
  effectScope,
  onScopeDispose,
  reactive,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
} from "reactivity";
import { HarnessAccessResource } from "../access.ts";
import {
  GatewayRpcContract,
  GatewayStateSyncContract,
  type HarnessCatalog,
} from "../contract.ts";
import type { HarnessMetadata } from "../registry.ts";

// Extensible interface: bridges UiGatewayService to any underlying client transport (Web / IPC / Direct).
export abstract class UiGatewayTransport {
  abstract readonly connected: MaybeRefOrGetter<boolean>;
  readonly readyAuthority?: MaybeRefOrGetter<AccessAuthority | undefined>;
  abstract forHarness(harnessId: string): Descriptor<TransportClient> | TransportClient;
}

class ForwardedTransportClient extends TransportClient {
  override readonly optimisticWindowMs: TransportClient["optimisticWindowMs"];

  constructor(private readonly target: TransportClient) {
    super();
    this.optimisticWindowMs = target.optimisticWindowMs;
  }

  override call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
    return this.target.call(route, options);
  }

  override stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    return this.target.stream(route, options);
  }

  override resource(
    route: string,
    options?: Pick<TransportCallOptions, "scope" | "input" | "signal" | "meta">,
  ): Promise<TransportResource | undefined> {
    return this.target.resource(route, options);
  }

  override resourceUrl(
    route: string,
    options?: Pick<TransportCallOptions, "scope" | "input">,
  ): string | undefined {
    return this.target.resourceUrl(route, options);
  }
}

function toTransportDescriptor(
  transportOrDescriptor: Descriptor<TransportClient> | TransportClient,
): Descriptor<TransportClient> {
  return transportOrDescriptor instanceof Descriptor
    ? transportOrDescriptor
    : createDescriptor(ForwardedTransportClient, transportOrDescriptor);
}

export class UiGatewayService {
  private readonly currentScope = inject(CurrentScope);
  private readonly stateSyncClient = inject(StateSyncClientService);
  private readonly rpcClient = inject(RpcClientService);
  private readonly gatewayTransport = optionalInject(UiGatewayTransport);
  private readonly fallbackTransport = optionalInject(TransportClient);
  private readonly parentAccess = optionalInject(UiAccessService);
  private readonly stateSync = shallowRef<
    StateSyncClient<typeof GatewayStateSyncContract> | undefined
  >(undefined);
  private rpc: RpcClient<typeof GatewayRpcContract> | undefined;
  private readonly initReady: Promise<void>;
  private readonly harnessScopes = new Map<string, Scope>();
  private readonly removers = reactive(new Map<string, (harnessId: string) => Promise<void>>());

  readonly connected: ComputedRef<boolean> = computed(() =>
    this.gatewayTransport ? toValue(this.gatewayTransport.connected) : true,
  );

  readonly catalog: ComputedRef<HarnessCatalog | undefined> = computed(
    () => this.stateSync.value?.catalog.value,
  );
  readonly harnesses: ComputedRef<readonly HarnessMetadata[]> = computed(
    () => this.stateSync.value?.catalog.value?.items ?? [],
  );
  readonly defaultHarnessId: ComputedRef<string | undefined> = computed(
    () => this.stateSync.value?.catalog.value?.defaultHarnessId,
  );

  constructor(private readonly harnessServices: ServiceEntries = []) {
    let resolveReady!: () => void;
    this.initReady = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const idleLocalDefaultId = computed(() => {
      const catalog = this.catalog.value;
      const defaultId = catalog?.defaultHarnessId;
      const meta = defaultId
        ? catalog?.items.find((item) => item.harnessId === defaultId)
        : undefined;
      return meta?.kind === "local" && meta.status === "idle" ? defaultId : undefined;
    });
    watch(this.harnesses, (items) => {
      if (!this.stateSync.value?.catalog.synced) return;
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
      const syncScope = effectScope();
      onScopeDispose(() => syncScope.stop());
      syncScope.run(() => {
        this.stateSync.value = this.stateSyncClient.use(GatewayStateSyncContract);
        this.rpc = this.rpcClient.use(GatewayRpcContract);
      });
      resolveReady();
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
      const entries: ServiceEntry[] = [
        createDescriptor(AccessScope, HarnessAccessResource.create({ harnessId })),
      ];
      if (this.gatewayTransport) {
        entries.push([
          TransportClient,
          toTransportDescriptor(this.gatewayTransport.forHarness(harnessId)),
        ]);
      } else if (this.fallbackTransport) {
        entries.push([TransportClient, toTransportDescriptor(this.fallbackTransport)]);
      }
      entries.push(RpcClientService, StreamClientService, StateSyncClientService);
      if (this.parentAccess !== undefined) {
        entries.push(createDescriptor(UiAccessService, { parent: this.parentAccess }));
      }
      entries.push(...this.harnessServices);
      child.provideAll(entries);
    } catch (error) {
      child.dispose();
      throw error;
    }
    this.harnessScopes.set(harnessId, child);
    return child;
  }

  async connect(harnessId: string): Promise<void> {
    if (!this.rpc) await this.initReady;
    return this.rpc!.connectHarness({ harnessId });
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
