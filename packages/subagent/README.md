```ts
interface Subagent {
  readonly id: SessionId; // Child session ID
  readonly name: string; // Unique within the parent session
}

interface CreateSubagentOptions {
  readonly name?: string; // Defaults to agent-N
  readonly description?: string; // Task description provided upon delegation
  readonly fork?: boolean; // Fork from parent session's current context
  readonly modelId?: ModelId; // Defaults to parent session's model
  readonly reasoning?: ModelOptionValue; // Reasoning setting for this model; defaults to parent session's per-model setting
  readonly preset?: AgentPreset | FsPath; // Overrides the child session's preset; FsPath loads the module's default-exported AgentPreset subclass via ModuleLoaderService with modulePath
}

// Session-scope service: subagents are normal sessions with SubagentOrigin, inheriting parent workspace, model, and preset
class SubagentService {
  readonly parentId: SessionId | undefined; // Parent session ID when this session is a subagent
  readonly name: string | undefined; // Subagent name when this session is a subagent
  readonly description: string | undefined; // Task description for this delegation
  get(name: string): Subagent | undefined;
  create(options?: CreateSubagentOptions): Promise<Subagent>; // Throws if name already exists
  send(agent: Subagent, prompt: string, signal?: AbortSignal): Promise<string>; // Run one turn and return the final reply; signal aborts the child session's run
}

// @harness/subagent/types
class SubagentOrigin extends SessionOrigin {
  readonly name: string;
  readonly description?: string;
  override inheritsParentAccess(): boolean; // true unless fallback: subagents inherit parent session access
}

class AgentMailMessage extends ContentMessage { // Message delivered from one agent to another's Context; preset determines how the model sees it
  readonly kind: string;
  readonly sender: string;
  readonly recipient: string;
}
```
