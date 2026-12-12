```ts
class ConfiguredAcpAgents {
  readonly agents: ComputedRef<readonly AcpAgentSummary[]>;
  save(input: SaveAcpAgent): AcpAgentSummary;
  reset(id: AgentPresetId, revision: string): AcpAgentSummary;
  remove(id: AgentPresetId, revision: string): void;
}

// @harness/configured-acp-agents/setups
function useAcpAgentStateSyncHandlers(): void; // registers ACP Agents StateSync handlers
function useAcpAgentRpcHandlers(): void; // registers ACP Agents RPC handlers
```

```ts
// @harness/configured-acp-agents/workbench
function useAcpModePickerSlot(): void; // registers the Composer left-side ACP mode picker slot
function useAcpAgentsSettingsPanel(): void; // registers the ACP Agents settings panel
function useManageAcpAgentsCommand(): void; // registers the command to open ACP Agents settings
```
