import { defineSetup, inject } from "@harness/di";
import { ExtensionService } from "@harness/extensions";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { NpmExtensionSourceService, type NpmExtensionSourceOptions } from "./service.ts";
import { NpmExtensionsRpc, NpmExtensionsStateSync } from "./types.ts";

export const useNpmExtensionSourceProvider = defineSetup((options: NpmExtensionSourceOptions) => {
  const service = inject(NpmExtensionSourceService);
  inject(ExtensionService).useProvider(service.createProvider(options));
});

export const useNpmExtensionsRpcHandlers = defineSetup(() => {
  const service = inject(NpmExtensionSourceService);
  const { update } = NpmExtensionsRpc.endpoints;
  inject(RpcServerService).useHandlers(NpmExtensionsRpc, {
    checkUpdates: () => service.checkUpdates(),
    update: (input) => {
      const { id, version } = update.input.parse(input);
      return service.update(id, version);
    },
  });
});

export const useNpmExtensionsStateSyncHandlers = defineSetup(() => {
  const service = inject(NpmExtensionSourceService);
  inject(StateSyncServerService).useHandlers(NpmExtensionsStateSync, {
    updates: () => service.updates,
  });
});
