```ts
function fetchCatalogJson(options: CatalogFetchOptions): Promise<unknown>; // 发送鉴权 GET JSON 请求并校验 HTTP 响应

abstract class ModelCatalogService {
  readonly models: readonly unknown[] | undefined; // 未刷新为 undefined；最近一次成功刷新；空数组清空，失败保留，旧请求不覆盖新请求
  refresh(signal?: AbortSignal): Promise<readonly unknown[]>; // 已取消的调用不加载，也不影响进行中的刷新
  protected abstract load(signal?: AbortSignal): Promise<readonly unknown[]>; // 协议实现负责加载和校验；基类不规定标识字段或条目结构
}
```

```ts
interface ModelCatalogRefreshOptions {
  readonly intervalMs?: number; // 每次请求完成到下一次请求的间隔；省略或 <= 0 则只刷新一次
  readonly timeoutMs?: number; // 单次请求超时，默认 10 秒
}

function useModelCatalogRefresh(catalog: ModelCatalogService, options?: ModelCatalogRefreshOptions): void; // 在当前 EffectScope 中后台刷新；释放时取消请求并停止定时器，失败保留快照
```
