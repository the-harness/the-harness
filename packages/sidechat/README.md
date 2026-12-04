```ts
function useSidechats(): void; // 在聊天服务和会话 RPC Scope 注册后调用，提供 SidechatService 和创建 RPC

class SidechatService {
  constructor(sessionId: string); // 向当前会话的 SlashCommandRegistry 贡献 /side；Sidechat 会话的 agent 额外获得隔离提示
  create(options?: CreateSidechatOptions): Promise<string>; // 分叉并登记会话，沿用来源的模型、preset 和推理选项，返回新会话 ID
}

// @harness/sidechat/types
interface CreateSidechatOptions {
  readonly beforeMessageId?: string; // 缺省从活动 run 起点或空闲时的已提交历史末尾分叉
  readonly afterMessageId?: string; // 从指定助手回合结束后分叉（与 beforeMessageId 互斥）
}

class SidechatOrigin extends SessionOrigin {
  readonly forkCursor: ContextCursor;
  readonly beforeMessageId?: string;
  readonly afterMessageId?: string;
}

class SidechatCommand extends BuiltinSlashCommand {
  readonly name: "side";
  readonly description: string;
}

// @harness/sidechat/contract
const SidechatRpcContract: RpcContract<{ // 命名空间 "sidechat"
  create: { beforeMessageId?: string; afterMessageId?: string } => string;
}>;
```

```ts
class UiSidechatService {
  registerCreator(sessionId: string, create: (options?: CreateSidechatOptions) => Promise<boolean>): () => void; // 注册指定会话的 Sidechat 创建器并返回注销函数
  create(sessionId: string, options?: CreateSidechatOptions): Promise<boolean>; // 从指定会话创建并打开 Sidechat
  open(session: { readonly id: string; readonly title?: string }, parentSessionId: string): void; // 在已有 Sidechat 分栏中打开，否则以来源会话标签页所在组为基准新建分栏
  openSession(session: SessionView): boolean; // 打开已有的 Sidechat，返回是否处理了本次打开请求
}

// @harness/sidechat/workbench
function useSidechatWorkbench(): void; // 提供 UiSidechatService，贡献 /side、消息菜单、会话标签和会话列表打开动作
```
