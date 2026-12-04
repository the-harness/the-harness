import { CurrentScope, inject } from "@harness/di";
import { PluginsRpc, pluginsScope, PluginsStateSync, type PluginInfo, type PluginSource } from "../types.ts";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { scopedTransport, Transport } from "@harness/transport";
import { computed, onScopeDispose } from "vue";

export class UiPluginClient {
  private readonly scope = this.createScope();
  readonly rpc = this.scope.get(RpcClientService);
  readonly stateSync = this.scope.get(StateSyncClientService);
  private readonly client = this.scope.run(() => ({
    rpc: this.rpc.use(PluginsRpc),
    state: this.stateSync.use(PluginsStateSync),
  }));
  readonly plugins = computed(() => this.client.state.plugins.value);

  private createScope() {
    const transport = inject(Transport);
    const scope = inject(CurrentScope).createChild({ id: pluginsScope });
    onScopeDispose(() => scope.dispose());
    scope.provideAll([
      [Transport, scopedTransport(pluginsScope, transport)],
      RpcClientService,
      StateSyncClientService,
    ]);
    return scope;
  }

  install(source: PluginSource): Promise<PluginInfo> {
    return this.client.rpc.install(source);
  }

  enable(id: string): Promise<void> {
    return this.client.rpc.enable({ id });
  }

  disable(id: string): Promise<void> {
    return this.client.rpc.disable({ id });
  }

  refresh(id: string): Promise<void> {
    return this.client.rpc.refresh({ id });
  }

  uninstall(id: string): Promise<void> {
    return this.client.rpc.uninstall({ id });
  }
}

export * from "../types.ts";
