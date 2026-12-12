```ts
class AcpAgentPreset extends AgentPreset {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly icon?: AgentPresetIcon;
}

const useAcpAgentPreset: (options: AcpAgentPresetOptions) => void; // @harness/acp-coding-agent/setups: registers the ACP preset with AgentPresetRegistry

const AcpModeField: SessionDigestField<string>; // @harness/acp-coding-agent/types: session-level ACP mode persistence field
```
