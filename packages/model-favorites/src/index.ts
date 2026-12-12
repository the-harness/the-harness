import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { computed, shallowRef } from "reactivity";
import { type ModelFavorite } from "./contract.ts";

export class ModelFavorites {
  private readonly sqlite = inject(SqliteService);
  private readonly records = shallowRef<readonly ModelFavorite[]>([]);
  readonly models = computed(() => this.records.value);

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.createTable("model_favorites", "provider TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (provider, id)");
      this.records.value = await this.sqlite.read<ModelFavorite>("SELECT provider, id FROM model_favorites ORDER BY rowid");
    });
  }

  set({ provider, id }: ModelFavorite, starred: boolean): void {
    const models = this.records.value;
    const matches = (model: ModelFavorite) => model.provider === provider && model.id === id;
    if (models.some(matches) === starred) return;

    if (starred) {
      this.sqlite.write("INSERT INTO model_favorites (provider, id) VALUES (?, ?)", provider, id);
    } else {
      this.sqlite.write("DELETE FROM model_favorites WHERE provider = ? AND id = ?", provider, id);
    }
    this.records.value = starred ? [...models, { provider, id }] : models.filter((model) => !matches(model));
  }
}
