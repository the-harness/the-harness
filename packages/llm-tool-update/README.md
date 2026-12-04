```ts
class AddToolMessage extends ContentMessage {
  readonly tool: ToolDeclaration;
}

class RemoveToolMessage extends ContentMessage {
  readonly toolName: string;
}

interface ProjectedToolUpdates {
  readonly request: LlmRequest;
  readonly deferredToolNames: ReadonlySet<string>;
}

function projectToolUpdates(
  request: LlmRequest,
  mode: LlmModelInfo["toolUpdate"],
): ProjectedToolUpdates; // 按模型 toolUpdate 能力将历史工具变更投影为顶层 tools 与增量/冻结消息

function compactToolMessages(
  messages: readonly Message[],
  registeredToolNames?: ReadonlySet<string>,
): Message[]; // 将历史工具变更消息折叠为当前活跃工具快照
```
