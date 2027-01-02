```ts
type ModelFavorite = Readonly<{ provider: string; id: string }>;

class ModelFavorites {
  readonly models: ComputedRef<readonly ModelFavorite[]>; // reactive starred model list restored from SQLite
  set(model: ModelFavorite, starred: boolean): void; // synchronously accepts and updates a single favorite
}

const useModelFavoritesRpcHandlers: () => void; // @harness/model-favorites/setups: registers favorite write RPC endpoints
const useModelFavoritesStateSyncHandlers: () => void; // @harness/model-favorites/setups: registers favorite read-only sync endpoints
```
