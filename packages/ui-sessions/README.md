```ts
// @harness/ui-sessions 与 @harness/ui-sessions/types 均从 @harness/session-catalog/types 重新导出
class SessionMeta extends ExtensibleFields {}
const SessionOriginField: FieldKey<SessionMeta, SessionOrigin>; // 读取会话来源

// SessionSummary / SessionSummarySchema 由 @harness/session-catalog/types 重新导出

interface SessionView {
  readonly id: string;
  readonly workspaceId: string;
  readonly parentId?: string; // 子会话（Sidechat、子 agent）的父会话
  readonly title: string; // 未命名时为 label，再缺省为 "New conversation"
  readonly label?: string; // 由 hooks.label 给出，会话列表在无状态描述时显示
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly pinnedAt?: number;
  readonly modelId?: string;
  readonly presetId?: string;
  readonly draft?: true; // 首次 run 前的草稿，可切换 preset
  readonly meta: SessionMeta;
}

const SessionsStateSyncContract: StateSyncContract<{
  readonly items: StateSyncArrayEndpoint<z.ZodType<SessionSummary>>; // 只读，变更走 SessionsRpcContract
}>

const SessionsRpcContract: RpcContract<{
  create: { id: string; workspaceId: string } => void; // 创建草稿
  rename: { id: string; title: string } => void;
  setMeta: { id: string; meta?: Record<string, unknown> } => void;
  pin: { id: string } => void;
  unpin: { id: string } => void;
  remove: { id: string } => void;
}>

// 可拓展接口：标注、打开和删除会话
interface UiSessionsHooks {
  readonly label: HookSlot<SessionMeta, string | undefined>; // 按会话元数据给出类别标签
  readonly open: HookSlot<SessionView, void>; // 从会话列表打开时触发，next 执行当前入口的默认打开行为
  readonly remove: HookSlot<string, void>; // 删除会话时触发，可在 terminal 前中止关联运行
}

class UiSessionsService {
  readonly menu: Menu<SessionMenuContext, "actions" | "destructive">; // 会话树菜单；各组定义默认项，扩展贡献由注册 scope 管理
  readonly activeId: Ref<string>; // 当前窗口激活会话 ID；写入保存为本地偏好（LocalSync），目录同步后偏好会话不存在时回落到 current
  readonly sessions: ComputedRef<readonly SessionView[]>; // 全部会话，含子会话
  readonly synced: ComputedRef<boolean>; // 会话列表是否已完成首次 StateSync 同步
  readonly topLevel: ComputedRef<readonly SessionView[]>; // 顶层会话；会话列表中子会话折叠在父会话下
  readonly current: ComputedRef<SessionView | undefined>;
  readonly hooks: UiSessionsHooks;
  newSession(workspaceId?: string): string; // 请求后端创建并激活，返回会话 ID
  openDraft(workspaceId?: string): string; // 复用目标 workspace 的已有草稿会话或新建草稿并激活，返回会话 ID
  whenCurrent(id: string, callback: () => void): void; // 该会话成为 current 且 DOM 更新后回调一次；期间切换到其他会话则放弃
  renameSession(id: string, title: string): void;
  commitMeta(id: string): void; // 将指定会话的 SessionMeta 扩展字段序列化并写入目录
  pinSession(id: string): void;
  unpinSession(id: string): void;
  removeSession(id: string): void; // 删除会话并清理所属 session 存储桶
  removeWorkspaceSessions(workspaceId: string): void; // 删除指定 Workspace 下的所有会话
}

interface SessionMenuContext {
  readonly node?: TreeNode;
  readonly workspaceId?: string;
  readonly canCollapse: boolean;
  readonly createConversation: () => void;
  readonly open: () => void;
  readonly runAction: (action: TreeAction) => void;
  readonly openFolder?: () => void;
  readonly collapseAll: () => void;
}

```
