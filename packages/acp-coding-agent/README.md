```ts
class AcpAgentPreset extends AgentPreset {
  readonly id: string;
  readonly name: string;
  readonly icon?: AgentPresetIcon;
}

function useAcpAgentPreset(options: AcpAgentPresetOptions): void; // 向 AgentPresetRegistry 注册 ACP preset
```
