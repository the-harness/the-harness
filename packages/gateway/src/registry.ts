import type { ServerTransport, TransportClient } from "@harness/transport";
import {
  computed,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
} from "reactivity";
import type { HarnessCatalog, HarnessConnectionStatus } from "./contract.ts";
import type { GatewayPeer } from "./index.ts";

export interface HarnessMetadata {
  readonly harnessId: string;
  readonly name: string;
  readonly kind: string;
  readonly location?: string;
  readonly status?: HarnessConnectionStatus;
  readonly error?: string;
}

// Extensible: runtime adapters provide their own resolution and disposal.
export interface HarnessRegistration {
  readonly meta: HarnessMetadata;
  resolveRuntime(peer?: GatewayPeer): Promise<ServerTransport | TransportClient>;
  onDisconnect?(listener: (error?: string) => void): () => void;
  dispose?(): Promise<void> | void;
}

export interface HarnessRegistry {
  readonly catalog: ComputedRef<HarnessCatalog>;
  register(registration: HarnessRegistration): void;
  unregister(harnessId: string): Promise<void>;
  use(registration: HarnessRegistration): void;
  list(): readonly HarnessMetadata[];
  setDefault(harnessId: string): void;
  getDefaultId(): string | undefined;
  resolve(harnessId?: string, peer?: GatewayPeer): Promise<ServerTransport | TransportClient>;
}

interface RegistryEntry {
  readonly registration: HarnessRegistration;
  status: HarnessConnectionStatus;
  error: string | undefined;
  stopDisconnect?: () => void;
}

export function createHarnessRegistry(): HarnessRegistry {
  const entries = new Map<string, RegistryEntry>();
  let defaultHarnessId: string | undefined;
  const catalog = shallowRef<HarnessCatalog>({ items: [] });

  function list(): readonly HarnessMetadata[] {
    return [...entries.values()].map(({ registration, status, error }) => ({
      ...registration.meta,
      status,
      error,
    }));
  }

  function publishCatalog(): void {
    catalog.value = { defaultHarnessId, items: list() };
  }

  function setStatus(
    entry: RegistryEntry,
    status: HarnessConnectionStatus,
    error: string | undefined,
  ): void {
    if (entry.status === status && entry.error === error) return;
    entry.status = status;
    entry.error = error;
    publishCatalog();
  }

  const registry: HarnessRegistry = {
    catalog: computed(() => catalog.value),
    register(registration: HarnessRegistration): void {
      const { harnessId } = registration.meta;
      if (entries.has(harnessId)) {
        throw new Error(`Harness '${harnessId}' is already registered`);
      }
      const entry: RegistryEntry = {
        registration,
        status: registration.meta.status ?? "idle",
        error: registration.meta.error,
      };
      entries.set(harnessId, entry);
      entry.stopDisconnect = registration.onDisconnect?.((error) => {
        if (entries.get(harnessId) !== entry) return;
        setStatus(entry, error ? "error" : "idle", error || undefined);
      });
      if (defaultHarnessId === undefined) {
        defaultHarnessId = harnessId;
      }
      publishCatalog();
    },

    async unregister(harnessId: string): Promise<void> {
      const existing = entries.get(harnessId);
      if (!existing) return;
      entries.delete(harnessId);
      existing.stopDisconnect?.();
      if (defaultHarnessId === harnessId) {
        defaultHarnessId = entries.keys().next().value;
      }
      publishCatalog();
      await existing.registration.dispose?.();
    },

    use(registration: HarnessRegistration): void {
      this.register(registration);
      onScopeDispose(() => {
        void this.unregister(registration.meta.harnessId);
      });
    },

    list,

    setDefault(harnessId: string): void {
      if (!entries.has(harnessId)) {
        throw new Error(`Unknown harnessId: ${harnessId}`);
      }
      defaultHarnessId = harnessId;
      publishCatalog();
    },

    getDefaultId(): string | undefined {
      return defaultHarnessId;
    },

    async resolve(harnessId?: string, peer?: GatewayPeer): Promise<ServerTransport | TransportClient> {
      const targetId = harnessId ?? defaultHarnessId;
      if (!targetId) {
        throw new Error("No harness registered");
      }
      const entry = entries.get(targetId);
      if (!entry) {
        throw new Error(`Unknown harnessId: ${targetId}`);
      }
      if (entry.status !== "connected") {
        setStatus(entry, "connecting", undefined);
      }
      try {
        const runtime = await entry.registration.resolveRuntime(peer);
        if (entries.get(targetId) !== entry) {
          throw new Error(`Harness '${targetId}' was unregistered during runtime resolution`);
        }
        setStatus(entry, "connected", undefined);
        return runtime;
      } catch (err) {
        if (entries.get(targetId) === entry) {
          setStatus(entry, "error", err instanceof Error ? err.message : String(err));
        }
        throw err;
      }
    },
  };
  return registry;
}
