```ts
interface ArchivedSession {
  readonly summary: SessionSummary;
  readonly archivedAt?: number; // 自身归档时间戳；跟随父会话归档的子会话为 undefined
}

interface ArchivedSessionView {
  readonly session: SessionView;
  readonly archivedAt?: number;
}

const SessionArchiveStateSyncContract: StateSyncContract<{
  readonly items: StateSyncArrayEndpoint<z.ZodType<ArchivedSession>>; // 按需同步的归档会话列表
}>

const SessionArchiveRpcContract: RpcContract<{
  archive: { id: string } => void;
  unarchive: { id: string } => void;
  remove: { id: string } => void;
}>

interface SessionArchiveHooks {
  readonly archive: HookSlot<string, void>; // 归档会话时触发，可在销毁 Scope 前清理前端状态
}

// 前端 DI service：按需订阅归档列表并调度归档/恢复/删除 RPC
// @harness/session-archive/ui
class UiSessionArchiveService {
  readonly hooks: SessionArchiveHooks;
  useArchived(): ComputedRef<readonly ArchivedSessionView[]>; // 在当前 EffectScope 中按需订阅归档会话
  archive(id: string): void;
  unarchive(id: string): void;
  remove(id: string): void; // 彻底删除已归档会话
}

// @harness/session-archive
class SessionArchiveService {
  readonly host: ReadonlySyncedArrayHost<ArchivedSession>; // 归档目录的只读同步宿主
  readonly items: readonly ArchivedSession[];
  archive(id: string): void; // 将会话及其后代移入归档表并从 SessionCatalog 移除
  unarchive(id: string): void; // 恢复自身归档且无归档祖先的会话及其非独立归档后代至 SessionCatalog
  remove(id: string): void; // 从归档表中连同后代一并彻底删除
}

function useSessionArchiveHandlers(): void; // 注册 SessionArchiveStateSyncContract 与 SessionArchiveRpcContract 服务端处理器

// @harness/session-archive/workbench
function useSessionArchiveWorkbench(): void; // 注册归档设置分类、归档面板与会话菜单归档动作
```
