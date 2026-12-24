```ts
// Extends AgentPreset (via PiCodingAgentPreset) with subagent (presetPath) and skill tools.
class TestPreset extends PiCodingAgentPreset {
  readonly name: string;
  readonly description: string;
  readonly icon: AgentPresetIcon;
  override setup(): void; // runs PiCodingAgentPreset.setup(), useSubagentTool(), and useSkillTool()
}

function createTestPreset(): TestPreset;
```
