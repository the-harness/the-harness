```ts
class StateSyncClientService {
  use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T>; // 在当前 EffectScope 中获取按 contract 共享的客户端（引用计数），最后一个使用方的 Scope 结束时释放（含同步流）
}

class StateSyncServerService {
  useHandlers<T extends StateSyncEndpoints>(contract: StateSyncContract<T>, hosts: StateSyncHosts<T>): void; // 在当前 EffectScope 中注册各端点的宿主解析函数，Scope 结束时关闭该注册的同步流
}

function streamStateSyncHost<TSnapshot, TFrame>(
  host: Pick<StateSyncHost<TSnapshot, TFrame>, "snapshot" | "subscribe">,
  signal: AbortSignal,
): AsyncGenerator<StateSyncStreamMessage<TSnapshot, TFrame>>; // 先发送快照，再推送更新，取消订阅时释放监听

function watchPublish(track: () => void, publish: () => void): () => boolean; // track 依赖变化时同步调用 publish；publish 期间的新变化在其返回后按序再发布；返回值表示是否正在发布

// 可拓展接口：实现自定义同步数据结构的服务端宿主
interface StateSyncHost<TSnapshot = unknown, TFrame = unknown, TPatch = unknown> {
  snapshot(): TSnapshot; // 已发布的状态
  subscribe(listener: (frame: TFrame) => void): () => void; // listener 内对宿主的同步写入在当前帧发完后发布
  apply?(patch: TPatch): unknown;
}

// 可拓展接口：实现自定义同步端点并接入 StateSyncContract
interface StateSyncEndpoint<
  TClient = unknown,
  THost extends StateSyncHost<any, any, any> = StateSyncHost<any, any, any>,
  TPatch = unknown,
> {
  readonly kind: string;
  readonly writable: boolean; // false 时补丁路由拒绝写入
  createClient(transport: Transport, paths: StateSyncClientPaths): TClient; // 在活动 EffectScope 中调用，Scope 停止时须释放资源
}

type ReadonlySyncedArrayHost<T, TWire = unknown> = Pick<SyncedArrayHost<T, TWire>, "snapshot" | "subscribe"> & { readonly items: readonly T[] }; // 只读数组端点的服务端宿主

interface ReadonlySyncedArrayClient<T> {
  readonly items: readonly T[];
  readonly synced: boolean; // 已应用首份服务端快照（含空快照）
}

class SyncedArrayClient<T> implements ReadonlySyncedArrayClient<T> {
  readonly items: T[]; // 本地写入自动作为补丁发送
  readonly pendingCount: number; // 尚未被服务端确认的本地补丁数（非响应式）
}

interface ReadonlySyncedRecordClient<T> {
  readonly items: ReadonlyMap<string, T>;
  readonly synced: boolean;
  get(key: string): T | undefined;
}

interface ReadonlySyncedValueClient<T> {
  readonly value: T | undefined;
  readonly synced: boolean;
}

const stateSync: {
  array<T extends z.ZodTypeAny, W extends boolean = false>(item: T, options?: { writable?: W; initialItems?: readonly z.infer<T>[] }): StateSyncArrayEndpoint<T, W>; // 有序数组同步端点；writable 时客户端为可写的 SyncedArrayClient
  value<T extends z.ZodTypeAny>(schema: T): StateSyncValueEndpoint<T>; // 只读单值同步端点
  record<T extends z.ZodTypeAny>(value: T): StateSyncRecordEndpoint<T>; // 只读稀疏键值表同步端点
};
```
