```ts
function useSessionForks(): void; // 在聊天服务和会话 RPC Scope 注册后调用，提供 SessionForkService 和分叉 RPC

class SessionForkService {
  constructor(sessionId: string);
  fork(options?: ForkSessionOptions): Promise<string>; // 从当前位置或指定消息边界分叉出独立会话，返回新会话 ID
}

interface ForkSessionOptions extends SessionForkOptions {
  readonly configureMeta?: (meta: SessionMeta, target: ForkTarget) => void; // 分叉时写入新会话的扩展元数据
  readonly inheritTitle?: boolean; // 是否沿用来源会话标题并追加 (Fork) 后缀，默认 true
}

// @harness/session-fork/types
interface SessionForkOptions {
  readonly beforeMessageId?: string; // 从指定用户消息前分叉
  readonly afterMessageId?: string; // 从指定助手回合后分叉（与 beforeMessageId 互斥）
}

// @harness/session-fork/contract
const SessionForkRpcContract: RpcContract<{ // 命名空间 "sessionFork"
  fork: SessionForkOptions => string;
}>;
```

```ts
// @harness/session-fork/ui
class UiSessionForkService {
  registerCreator(sessionId: string, fork: (options?: SessionForkOptions) => Promise<boolean>): () => void; // 注册指定会话的分叉器并返回注销函数
  fork(sessionId: string, options?: SessionForkOptions): Promise<boolean>; // 分叉并打开新会话
}

// @harness/session-fork/workbench
function useSessionForkWorkbench(): void; // 提供 UiSessionForkService，向 ChatTurnActionsSlot 贡献分叉按钮，并注册 /fork 命令与消息菜单动作
```
