import { useAccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ModelFavoritesRpcContract, ModelFavoritesStateSyncContract } from "./contract.ts";
import { ModelFavorites } from "./index.ts";

export const useModelFavoritesRpcHandlers = defineSetup(() => {
  const favorites = inject(ModelFavorites);
  inject(RpcServerService).useHandlers(ModelFavoritesRpcContract, {
    set: ({ model, starred }) => favorites.set(model, starred),
  });
});

export const useModelFavoritesStateSyncHandlers = defineSetup(() => {
  const models = new SyncedValueHost(inject(ModelFavorites).models);
  useAccessGuard(ModelFavoritesStateSyncContract.endpoints.models.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(ModelFavoritesStateSyncContract, {
    models: () => models,
  });
});
