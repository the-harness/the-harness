import { CurrentScope, inject } from "@harness/di";
import { ExtensionsRpc, extensionsScope, ExtensionsStateSync, type ExtensionInfo, type ExtensionSource } from "../types.ts";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { computed, onScopeDispose } from "vue";

export class UiExtensionClient {
  private readonly scope = this.createScope();
  readonly rpc = this.scope.get(RpcClientService);
  readonly stateSync = this.scope.get(StateSyncClientService);
  private readonly client = this.scope.run(() => ({
    rpc: this.rpc.use(ExtensionsRpc),
    state: this.stateSync.use(ExtensionsStateSync),
  }));
  readonly extensions = computed(() => this.client.state.extensions.value);

  private createScope() {
    const transport = inject(TransportClient);
    const scope = inject(CurrentScope).createChild({ id: extensionsScope });
    onScopeDispose(() => scope.dispose());
    scope.provideAll([
      [TransportClient, transport.childScope(extensionsScope)],
      RpcClientService,
      StateSyncClientService,
    ]);
    return scope;
  }

  install(source: ExtensionSource): Promise<ExtensionInfo> {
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
