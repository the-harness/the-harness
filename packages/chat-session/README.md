```ts
function useChatSessions(): void; // 经 SessionManager 在每个 session Scope 中提供 CwdService、ModelSelectionService、ChatRunService、SkillsService、SlashCommandRegistry、ChatSession；会话激活后再挂载 Context、AgentLoop、ToolCallService 等 agent 运行时与 preset

// 可拓展接口：为会话的 agent 注册行为
interface ChatSessionHooks {
  readonly setupAgent: HookSlot<void>; // 会话激活时在 session Scope 内执行，先于 preset setup
  readonly runEnd: HookSlot<ChatRunEnd>; // 每个 run 结束后执行（含中止与失败），先于自动续跑
}

// session Scope 服务：一个会话的聊天运行时（构造参数为 sessionId 与所在 Scope）；模型与 preset 存于 SessionCatalog 的会话条目
class ChatSession {
  readonly pending: SyncedArrayHost<UserMessage>; // steer 输入
  readonly queue: SyncedArrayHost<UserMessage>; // 后续 turn 排队
  readonly status: SyncedValueHost<ChatRunState>;
  readonly releasableCallIds: SyncedValueHost<string[]>; // 当前运行中且可释放的工具 callId 列表
  readonly hooks: ChatSessionHooks;
  readonly context: Context; // 首次读取已落盘会话或首次 run 时激活会话（挂载 agent 运行时，preset 随之固定）并返回其 Context；草稿抛错
  readonly selectedPresetId: ComputedRef<string | undefined>; // 当前会话实际选中的 preset ID（响应式）
  readonly models: ComputedRef<readonly ChatModel[]>; // 当前会话经 preset.prepare() 解析后的可用模型列表（响应式）
  loadMessages(options?: { readonly before?: number; readonly limit?: number }): Promise<ChatMessagesPage>; // 倒序分页读取历史消息（不含 supplementary 的 agent 内部消息）；草稿返回空页
  configure(options: ChatRunOptions): void; // 模型及其思考设置从下一个 run 起生效，包括自动启动的排队 turn；非草稿会话忽略 preset
  start(options?: ChatRunOptions): void; // 先 configure(options)；空闲时按 pending → queue 首个 turn 启动 run 并落盘草稿，结束后自动续跑，未产出即中止或失败时退回 pending；未命名会话以首条输入命名
  stream(options?: ChatRunOptions): AsyncIterable<ChatStreamEvent>; // start 并订阅
  attach(signal?: AbortSignal): AsyncIterable<ChatStreamEvent>; // 从头重放并订阅活跃 run（无则立即结束，signal 中止时结束）
  abort(): boolean;
  releaseTool(callId: string): boolean; // 触发指定运行中工具调用的释放信号
  acknowledgeStatus(): void;
  append(message: Message, options?: { readonly trigger?: boolean }): void; // 激活会话并追加到 agent 的 Context，运行中时同时推给订阅方；trigger 在空闲时无新输入地启动一个 run
}

// @harness/chat-session/types：无运行时入口
interface ChatRunOptions {
  readonly modelId?: string;
  readonly presetId?: string;
  readonly reasoning?: ChatReasoning | null; // 按模型保存思考设置；null 恢复提供方默认
}

type ChatReasoning = boolean | string;

const ChatDurationField: FieldKey<MessageMeta, number>; // 助手步骤耗时（毫秒，含工具执行），随消息保存
const ChatTimestampField: FieldKey<MessageMeta, number>; // 用户消息提交时间（Unix 毫秒），随消息保存
const TurnGroupField: FieldKey<MessageMeta, string>; // 同一 turn 的排队消息分组
const ChatReasoningField: FieldKey<SessionMeta, Record<string, ChatReasoning>>; // 会话中各模型的思考设置
const AcpModeField: FieldKey<SessionMeta, string>; // ACP 会话的当前模式 ID

interface ChatRunEnd {
  readonly stopReason: "completed" | "aborted" | "error";
  readonly reply?: string; // 该 run 最后一条非空助手文本
  readonly error?: string;
}

interface ChatRunState {
  readonly runId: string | null; // 活跃 run，订阅方据此重放同一 run
  readonly before: number; // run 开始前的 batch 数，即 run 之前历史的分页游标
  readonly notice: string;
}

type ChatStreamEvent = // run 以核心类型重放：已提交的消息（被消费的输入、每步最终的助手消息、工具结果）与当前步的增量
  | { readonly type: "message"; readonly message: SerializedVariant }
  | { readonly type: "chunk"; readonly chunk: Exclude<LlmChunk, { readonly type: "finish" }> }
  | { readonly type: "tool_output"; readonly id: string; readonly delta: string }
  | { readonly type: "error"; readonly message: string };

interface ChatMessagesPage {
  readonly messages: readonly SerializedVariant[];
  readonly nextBefore: number | null;
  readonly hasMore: boolean;
}
```

```ts
// @harness/chat-session/handlers
function useChatHandlers(): void; // 注册 chat 契约的服务端实现

// @harness/chat-session/ui
class UiChatService {
  readonly sessionId: string;
  readonly notice: ShallowRef<string>; // 聊天流中的请求错误（ChatRunState.notice）；新请求开始时清除
  isRunning(): boolean; // 服务端是否有活跃 run（与发起方无关）
  startRun(): Promise<void>; // 使用当前模型、preset 与思考配置启动服务端 run
  abort(): void;
  resolveInteraction(id: string, result: InteractionResult): Promise<boolean>; // 提交或跳过当前会话中的待回答请求
  acknowledgeStatus(): void; // 标记当前会话状态已读（清除 Completed / Failed 这类终态）
}
```
