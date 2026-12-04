```ts
interface ModelSelection {
  readonly provider: string;
  readonly model: string;
  readonly reasoning?: boolean | string;
  readonly temperature?: number;
  readonly maxTokens?: number;
}

class ModelSelectionService {
  readonly current: ModelSelection; // 当前模型及推理参数的只读响应式快照
  constructor(initial?: ModelSelection);
  select(selection: ModelSelection): void; // 更新当前模型选择
}

// @harness/model-selection/ui
const ChatReasoningField: FieldKey<SessionMeta, Readonly<Record<string, ChatReasoning>>>; // 会话中各模型的思考设置；缺省使用提供方默认值

interface SessionModelSelection {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<string>;
  readonly reasoning: WritableComputedRef<ChatReasoning | undefined>; // 当前会话、当前模型的思考设置；undefined 恢复提供方默认
  refreshModels(): Promise<void>;
  ensureModels(): Promise<void>;
}

class UiModelSelectionService {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<string>;
  refreshModels(): Promise<void>;
  ensureModels(): Promise<void>;
  forSession(sessionId: string): SessionModelSelection; // 获取绑定到指定会话的 Model/Thinking 选择视图
}
```
