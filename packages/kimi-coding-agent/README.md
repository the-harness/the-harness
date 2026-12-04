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
    readonly registerTools?: boolean; // 默认注册 Kimi 内置工具、Agent/AgentSwarm/Tower 与 MCP
  }): void;
}

useKimiCodingAgentPreset(options?: KimiCodingAgentOptions): void; // 在当前 EffectScope 中向 AgentPresetRegistry 注册 kimi-coding-agent preset

function buildKimiSystemPrompt(context: KimiPromptContext, options?: KimiSystemPromptOptions): string; // 渲染 Kimi Code 的系统提示词
```
