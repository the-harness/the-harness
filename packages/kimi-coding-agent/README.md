```ts
interface KimiCodingAgentOptions {
  readonly productName?: string;
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly subagent?: KimiSubagentServiceOptions;
}

class KimiCodingAgentPreset extends AgentPreset {
  readonly productName?: string;
  readonly systemPrompt?: string;
  readonly appendSystemPrompt?: string;
  readonly subagent?: KimiSubagentServiceOptions;
  setup(options?: {
    readonly registerTools?: boolean; // registers built-in Kimi tools, Agent/AgentSwarm/Tower, and MCP by default
  }): void;
}

function buildKimiSystemPrompt(context: KimiPromptContext, options?: KimiSystemPromptOptions): string; // renders the Kimi Code system prompt
```
