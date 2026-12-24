import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ExtensionService } from "./service.ts";
import { ExtensionsRpc, ExtensionsStateSync } from "./types.ts";

export const useExtensionsRpcHandlers = defineSetup(() => {
  const service = inject(ExtensionService);
  const { install, enable, disable, refresh, uninstall } = ExtensionsRpc.endpoints;
  inject(RpcServerService).useHandlers(ExtensionsRpc, {
    install: (input: unknown) => service.install(install.input.parse(input)),
    enable: (input: unknown) => service.enable(enable.input.parse(input).id),
    disable: (input: unknown) => service.disable(disable.input.parse(input).id),
    refresh: (input: unknown) => service.refresh(refresh.input.parse(input).id),
    uninstall: (input: unknown) => service.uninstall(uninstall.input.parse(input).id),
  });
});

export const useExtensionsStateSyncHandlers = defineSetup(() => {
  const extensions = new SyncedValueHost(inject(ExtensionService).extensions);
  inject(StateSyncServerService).useHandlers(ExtensionsStateSync, {
    extensions: () => extensions,
  });
});
