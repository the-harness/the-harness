```ts
class KimiSwarmService {
  readonly sessionId: SessionId;
  readonly modeHost: SyncedValueHost<SwarmModeState>;
  readonly runsHost: SyncedValueHost<Record<string, SwarmRunSnapshot>>;
  readonly isActive: ComputedRef<boolean>;
  readonly mode: ComputedRef<SwarmModeState>;
  enter(trigger: SwarmModeTrigger): SwarmModeState;
  exit(): SwarmModeState;
  onEnter(listener: () => void): () => void;
  abortSwarm(toolCallId: ToolCallId): boolean;
  runBatch<T>(input: {...}): Promise<readonly SwarmBatchRunResult<T>[]>;
}

class AgentRunBatch<T> {
  run(): Promise<Array<SwarmBatchRunResult<T>>>;
}

class SwarmSlashCommand extends BuiltinSlashCommand {}

const useKimiSwarmSlashCommand: () => void; // registers /swarm slash command
const useKimiSwarmStateSync: () => void; // registers Swarm StateSync contract
const useKimiSwarmRpc: () => void; // registers Swarm RPC contract
const useKimiSwarmAgentHooks: () => void; // attaches Swarm round hooks
const useAgentSwarmTool: () => void; // registers AgentSwarm tool
```

```ts
class UiKimiSwarmService {
  readonly currentSession: ComputedRef<UiKimiSwarmSession | undefined>;
  forSession(sessionId: SessionId): UiKimiSwarmSession | undefined;
  openInspector(sessionId: SessionId, agentId: KimiSubagentId, title?: string): void;
  openTasksPanel(): void;
  toggleMode(): void;
}

class SubagentInspectorTabDescriptor extends TabDescriptor {
  readonly agentId: KimiSubagentId;
  readonly sessionId: SessionId;
  readonly title?: string;
}

class AgentSwarmProgressEstimator {
  syncSnapshot(members: readonly SwarmMemberSnapshot[], nowMs: number): void;
  estimateDisplayTicks(memberKey: string, phase: SwarmMemberPhase, capacityTicks: number, nowMs: number): number;
}

const useSubagentInspectorTab: () => void; // registers subagent inspector tab renderer
const useKimiSwarmToolCallSlot: () => void; // registers Swarm / Agent tool-call card slot
const useKimiSwarmComposerSlot: () => void; // registers Swarm composer badge slot
const useKimiTasksPanel: () => void; // registers Agent Tasks bottom panel
const useKimiOpenTasksCommand: () => void; // registers Open Agent Tasks panel command
const useKimiToggleSwarmCommand: () => void; // registers Toggle Agent Swarm mode command
```
