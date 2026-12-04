```ts
type ModelFavorite = Readonly<{ provider: string; id: string }>;

class ModelFavorites {
  readonly models: ComputedRef<readonly ModelFavorite[]>; // 从 SQLite 恢复的响应式星标列表
  set(model: ModelFavorite, starred: boolean): void; // 同步受理并更新单个星标
}

function useModelFavoritesHandlers(): void; // 注册星标写入与只读同步端点
```
