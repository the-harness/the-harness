import { defineSetup, inject } from "@harness/di";
import { ExtensionService } from "@harness/extensions";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { VscodeExtensionSourceService } from "./service.ts";
import { VscodeExtensionsRpc, VscodeExtensionsStateSync } from "./types.ts";

export const useVscodeExtensionSourceProvider = defineSetup(() => {
  const service = inject(VscodeExtensionSourceService);
  inject(ExtensionService).useProvider(service.createProvider());
});

export const useVscodeExtensionsRpcHandlers = defineSetup(() => {
  const service = inject(VscodeExtensionSourceService);
  const { getDetails, install, setDirectories } = VscodeExtensionsRpc.endpoints;
  inject(RpcServerService).useHandlers(VscodeExtensionsRpc, {
    listCatalog: () => service.listCatalog(),
    getDetails: (input) => {
      const { id } = getDetails.input.parse(input);
      return service.getDetails(id);
    },
    install: (input) => {
      const { id } = install.input.parse(input);
      return service.install(id);
    },
    setDirectories: (input) => {
      const { directories } = setDirectories.input.parse(input);
      service.setDirectories(directories);
    },
    resetDirectories: () => {
      service.resetDirectories();
    },
  });
});

export const useVscodeExtensionsStateSyncHandlers = defineSetup(() => {
  const service = inject(VscodeExtensionSourceService);
  inject(StateSyncServerService).useHandlers(VscodeExtensionsStateSync, {
    config: () => service.config,
  });
});
