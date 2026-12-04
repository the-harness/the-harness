import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed, shallowRef } from "reactivity";
import { ModelFavoritesRpcContract, ModelFavoritesStateSyncContract, type ModelFavorite } from "./contract.ts";

export class ModelFavorites {
  private readonly sqlite = inject(SqliteService);
  private readonly records = shallowRef<readonly ModelFavorite[]>([]);
  readonly models = computed(() => this.records.value);

  constructor() {
    this.sqlite.createTable("model_favorites", "provider TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (provider, id)");
    this.records.value = this.sqlite.read<ModelFavorite>("SELECT provider, id FROM model_favorites ORDER BY rowid");
  }

  set({ provider, id }: ModelFavorite, starred: boolean): void {
    const models = this.records.value;
    const matches = (model: ModelFavorite) => model.provider === provider && model.id === id;
    if (models.some(matches) === starred) return;

    this.sqlite.write(() => [starred
      ? ["INSERT INTO model_favorites (provider, id) VALUES (?, ?)", provider, id]
      : ["DELETE FROM model_favorites WHERE provider = ? AND id = ?", provider, id]]);
    this.records.value = starred ? [...models, { provider, id }] : models.filter((model) => !matches(model));
  }
}

export function useModelFavoritesHandlers(): void {
  const favorites = inject(ModelFavorites);
  const models = new SyncedValueHost(favorites.models);
  inject(RpcServerService).useHandlers(ModelFavoritesRpcContract, {
    set: ({ model, starred }) => favorites.set(model, starred),
  });
  inject(StateSyncServerService).useHandlers(ModelFavoritesStateSyncContract, {
    models: () => models,
  });
}
