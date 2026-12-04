import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { PluginsRpc, PluginsStateSync } from "./types.ts";
import { PluginService } from "./service.ts";

export function usePluginsHandlers(): void {
  const service = inject(PluginService);
  const plugins = new SyncedValueHost(service.plugins);
  const { install, enable, disable, refresh, uninstall } = PluginsRpc.endpoints;
  inject(RpcServerService).useHandlers(PluginsRpc, {
    install: (input) => service.install(install.input.parse(input)),
    enable: (input) => service.enable(enable.input.parse(input).id),
    disable: (input) => service.disable(disable.input.parse(input).id),
    refresh: (input) => service.refresh(refresh.input.parse(input).id),
    uninstall: (input) => service.uninstall(uninstall.input.parse(input).id),
  });
  inject(StateSyncServerService).useHandlers(PluginsStateSync, {
    plugins: () => plugins,
  });
}
