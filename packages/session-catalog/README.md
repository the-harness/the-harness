```ts
class SessionMeta extends ExtensibleFields {}

// 可拓展变体：不同会话来源可携带各自的数据
class SessionOrigin extends ExtensibleVariants {}
const SessionOriginField: FieldKey<SessionMeta, SessionOrigin>; // 存于 SessionMeta

interface SessionSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly parentId?: string; // 父会话（如 Sidechat、子 agent），创建后不变
  readonly title?: string; // 未命名时缺省（ChatSession 以首条输入命名）
  readonly createdAt: number;
  readonly updatedAt: number; // 最近一次用户 prompt 时间，新建时等于 createdAt
  readonly pinnedAt?: number; // 置顶时间戳，有值即表示置顶
  readonly draft?: true; // 草稿只在内存中，commit 后落盘
  readonly modelId?: string; // 会话所用模型
  readonly presetId?: string; // 会话所用 Agent Preset（草稿之外均已锁定）
  readonly meta?: Readonly<Record<string, unknown>>; // 扩展字段（如 UI 的 SessionMeta）
}

interface CreateSessionInput {
  readonly id?: string; // 缺省生成 UUID
  readonly workspaceId: string;
  readonly parentId?: string;
  readonly modelId?: string;
  readonly presetId?: string;
  readonly meta?: Record<string, unknown>;
  readonly draft?: boolean;
}

class SessionCatalog {
  readonly host: ReadonlySyncedArrayHost<SessionSummary>; // 按活跃时间倒序，提供快照与更新订阅
  readonly items: readonly SessionSummary[];
  get(id: string): SessionSummary | undefined;
  create(input: CreateSessionInput): SessionSummary; // 原子创建带初始配置的会话，已存在则原样返回；草稿的后续修改均不落盘
  commit(id: string): void; // 按当前字段落盘草稿；非草稿忽略
  restore(summaries: readonly SessionSummary[]): void; // 按受理时的摘要与扩展字段快照恢复会话并落盘
  rename(id: string, title: string): void; // 空白标题忽略
  configure(id: string, config: { readonly modelId?: string | null; readonly presetId?: string }): void; // 仅覆盖已给出的字段；modelId 为 null 时清空
  setMeta(id: string, meta: Record<string, unknown> | undefined): void;
  touch(id: string): void; // 更新活跃时间并按 updatedAt 倒序重排
  pin(id: string): void; // 置顶会话（已置顶则幂等忽略）
  unpin(id: string): void; // 取消置顶
  remove(id: string): void; // 连同子会话一并删除
  onCreate(listener: (id: string) => void): () => void;
  onRemove(listener: (id: string) => void): () => void;
}

// @harness/session-catalog/types 导出 SessionMeta、SessionOrigin、SessionOriginField、SessionSummary 和 SessionSummarySchema
```
