```ts
function useSubagents(): void; // 在 useChatSessions 之后调用，为每个会话提供 SubagentService

interface Subagent {
  readonly id: string; // 子会话 ID
  readonly name: string; // 在父会话内唯一
  readonly chat: ChatSession;
}

interface CreateSubagentOptions {
  readonly name?: string; // 缺省生成 agent-N
  readonly description?: string; // 委派时提供的任务说明
  readonly fork?: boolean; // 从父会话当前上下文分叉
  readonly modelId?: string; // 缺省沿用父会话的模型
  readonly reasoning?: ChatReasoning; // 该模型的思考设置；缺省沿用父会话的各模型设置
}

// session Scope 服务：子 agent 是带 SubagentOrigin 的普通会话，沿用父会话的 workspace、模型与 preset
class SubagentService {
  constructor(sessionId: string);
  readonly parentId: string | undefined; // 本会话是子 agent 时为父会话 ID
  readonly name: string | undefined; // 本会话是子 agent 时为其名字
  readonly description: string | undefined; // 本次委派的任务说明
  get(name: string): Subagent | undefined;
  create(options?: CreateSubagentOptions): Promise<Subagent>; // 名字已存在时抛错
  send(agent: Subagent, prompt: string, signal?: AbortSignal): Promise<string>; // 运行一个 turn 并返回对该输入的最后回复；signal 中止子会话的 run
}

// @harness/subagent/types
class SubagentOrigin extends SessionOrigin {
  readonly name: string;
  readonly description?: string;
}

class AgentMailMessage extends ContentMessage { // 一个 agent 投递到另一个 agent Context 的消息，由 preset 决定模型看到的形式
  readonly kind: string;
  readonly sender: string;
  readonly recipient: string;
}
```

```ts
useSubagentWorkbench(): void // 渲染 agent 间消息（AgentMailMessage）为可展开的一行；将子 agent 会话标记为 Subagent；子会话有待回答的交互时弹出通知，选择 Open 在 tab 中打开该会话
```
