```ts
// Standalone AgentPreset assembling PTC-native run_code, ThePromptService, and @harness/the-ptc namespaces.
class TheAgentPreset extends AgentPreset {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly description: string;
  readonly icon: AgentPresetIcon;
  override setup(): void;
}
```
