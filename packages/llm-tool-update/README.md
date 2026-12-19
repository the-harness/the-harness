```ts
class AddToolMessage extends ContentMessage {
  readonly tool: ToolDeclaration;
}

class RemoveToolMessage extends ContentMessage {
  readonly toolName: string;
}

interface ProjectedToolUpdates {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolDeclaration[];
  readonly deferredToolNames: ReadonlySet<string>;
}

const ModelToolUpdateField: FieldKey<LlmModelInfo, "in-history" | "addition-only">;

function projectToolUpdates(
  messages: readonly Message[],
  mode: "in-history" | "addition-only" | undefined,
): ProjectedToolUpdates; // projects historical tool updates into top-level tools and incremental/frozen messages per model toolUpdate capability

function compactToolMessages(
  messages: readonly Message[],
  registeredToolNames?: ReadonlySet<string>,
): Message[]; // folds historical tool update messages into a snapshot of currently active tools
```
