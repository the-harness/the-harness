import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import {
  ProviderManagerContract,
  ProviderManagerStateSyncContract,
  RemoveProviderInputSchema,
} from "./contract.ts";
import { ProviderManagerService } from "./service.ts";

export const useProviderManagerStateSyncHandlers = defineSetup(() => {
  const service = inject(ProviderManagerService);
  const types = new SyncedValueHost(service.types);
  const providers = new SyncedValueHost(service.providers);
  inject(StateSyncServerService).useHandlers(ProviderManagerStateSyncContract, {
    types: () => types,
    providers: () => providers,
  });
});

export const useProviderManagerRpcHandlers = defineSetup(() => {
  const service = inject(ProviderManagerService);
  inject(RpcServerService).useHandlers(ProviderManagerContract, {
    save: (input) => service.save(input),
    remove(input) {
      const { id, revision } = RemoveProviderInputSchema.parse(input);
      service.remove(id, revision);
    },
  });
});
