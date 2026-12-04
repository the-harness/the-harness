```ts
class ConfiguredAcpAgents {
  readonly agents: ComputedRef<readonly AcpAgentSummary[]>;
  save(input: SaveAcpAgent): AcpAgentSummary;
  reset(id: string, revision: string): AcpAgentSummary;
  remove(id: string, revision: string): void;
}

function useAcpAgentHandlers(): void; // 注册 ConfiguredAcpAgents 及对应 RPC / StateSync handlers
```

```ts
// @harness/configured-acp-agents/workbench
function useConfiguredAcpAgentsWorkbench(): void; // 注册 ACP Agents 设置面板与命令
```
