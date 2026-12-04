# @harness/user-interaction

```ts
// 可拓展基类：所有需要人类介入的挂起请求
abstract class InteractionRequest extends ExtensibleVariants {
  validateResponse(data: unknown): boolean; // 变体可覆盖，以校验请求收到的答案
}

class UserInputInteraction extends InteractionRequest {
  readonly callId?: string;
  readonly questions: readonly UserInputQuestion[];
  validateResponse(data: unknown): boolean; // 校验答案与提问及其选项匹配
}

// @harness/user-interaction/ui
const AskUserCard: Component<{ request: UserInputInteraction; resolve: (result: InteractionResult<UserInputResponse>) => Promise<boolean> }>;
class UiInteractionService {
  readonly active: ComputedRef<ReadonlyMap<string, readonly InteractionEntry[]>>; // 按 sessionId 聚合的只读同步表
  get(sessionId: string): readonly InteractionEntry[];
}

class SessionInteractionService {
  readonly pending: ComputedRef<readonly InteractionEntry[]>;
  request<TRes = unknown>(
    req: InteractionRequest,
    options?: { signal?: AbortSignal; steerSignal?: AbortSignal }
  ): Promise<InteractionResult<TRes>>;
  resolve(id: string, result: InteractionResult): boolean; // 完成本会话中仍待回答的请求
}

class InteractionHostService {
  readonly active: SyncedRecordHost<readonly InteractionEntry[]>;
}
```
