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
const useKimiSwarmPrepareMessagesHook: () => void; // injects swarm turn reminders on ModelInput.hooks.build
const useKimiSwarmToolExecuteHook: () => void; // rejects mixed or multiple AgentSwarm tool calls on ToolCallService.hooks.execute
const useKimiSwarmAutoExitWatch: () => void; // exits task/tool-triggered swarm mode when AgentLoop becomes idle
const useAgentSwarmTool: () => void; // registers AgentSwarm tool
```

```ts
class UiKimiSwarmSessionService { // provided in chat scopes
  readonly sessionId: SessionId;
  readonly agents: ComputedRef<Readonly<Record<string, KimiSubagentSnapshot>>>;
  readonly tasks: ComputedRef<readonly KimiTaskSummary[]>;
  readonly swarmMode: ComputedRef<SwarmModeState>;
  readonly swarmRuns: ComputedRef<Readonly<Record<string, SwarmRunSnapshot>>>;
  loadSubagentMessages(agentId: KimiSubagentId, options?: { readonly before?: number; readonly limit?: number }): Promise<ChatMessagesPage>;
  stopSubagent(agentId: KimiSubagentId, reason?: string): Promise<boolean>;
  detachForeground(target?: { readonly toolCallId?: ToolCallId; readonly agentId?: KimiSubagentId }): Promise<number>;
  stopTask(taskId: string, reason?: string): Promise<boolean>;
  sendSubagentMessage(agentId: KimiSubagentId, text: string): Promise<boolean>;
  setSwarmMode(active: boolean): Promise<SwarmModeState>;
  abortSwarm(toolCallId: ToolCallId): Promise<boolean>;
}

class UiKimiSwarmService {
  readonly currentSession: ComputedRef<UiKimiSwarmSessionService | undefined>;
  forSession(sessionId: SessionId): UiKimiSwarmSessionService | undefined;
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
const useKimiSwarmComposerSlot: (sessionId: SessionId) => void; // registers UiKimiSwarmSessionService and Swarm composer badge slot in the current chat scope
const useKimiTasksPanel: () => void; // registers Agent Tasks bottom panel
const useKimiOpenTasksCommand: () => void; // registers Open Agent Tasks panel command
const useKimiToggleSwarmCommand: () => void; // registers Toggle Agent Swarm mode command
```
