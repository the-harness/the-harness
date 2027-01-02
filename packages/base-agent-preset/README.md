```ts
// Base AgentPreset for chat-backed agents; subclasses override prepare()/setup() and call super.
abstract class BaseAgentPreset extends AgentPreset {
  override prepare(): void; // mounts session-scoped preparation services (ModelSelectionService with session model sync, SkillsService, ToolCallService, etc.); subclasses provide overrides before super.prepare()
  override setup(): void; // subclasses provide overrides (e.g. ModelInput) before super.setup(); mounts Context, AgentLoop, ChatControlService, ChatTranscriptService, and chat runtime hooks
}
```
