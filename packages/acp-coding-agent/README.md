```ts
class AcpAgentPreset extends AgentPreset {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly description: string;
  readonly icon: AgentPresetIcon;
  readonly modes: readonly AcpPresetMode[] | undefined;
  readonly defaultModeId: string | undefined;
}

// @harness/acp-coding-agent/setups
const useAcpAgentPreset: (options: AcpAgentPresetOptions) => void; // registers the ACP preset with AgentPresetRegistry
const useAcpModeHandlers: () => void; // registers ACP mode StateSync and RPC handlers

// @harness/acp-coding-agent/types
const AcpModeField: FieldKey<SessionDigest, string>; // session-level ACP mode persistence field

// @harness/acp-coding-agent/contract
const AcpModeRpcContract; // setMode
const AcpModeStateSyncContract; // modes

// @harness/acp-coding-agent/workbench
const useAcpModePickerSlot: () => void; // registers the Composer left-side ACP mode picker slot
```
