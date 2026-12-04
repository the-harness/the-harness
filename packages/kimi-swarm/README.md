```ts
class KimiSwarmService {
  readonly sessionId: string;
  readonly modeHost: SyncedValueHost<SwarmModeState>;
  readonly runsHost: SyncedValueHost<Record<string, SwarmRunSnapshot>>;
  readonly isActive: boolean;
  readonly mode: SwarmModeState;
  enter(trigger: SwarmModeTrigger): SwarmModeState;
  exit(): SwarmModeState;
  onEnter(listener: () => void): () => void;
  mountAgentHooks(): void;
  abortSwarm(toolCallId: string): boolean;
  runBatch<T>(input: {...}): Promise<readonly SwarmBatchRunResult<T>[]>;
}

class AgentRunBatch<T> {
  run(): Promise<Array<SwarmBatchRunResult<T>>>;
}

class SwarmSlashCommand extends BuiltinSlashCommand {}

function useKimiSwarmHandlers(): void; // 在 SessionManager 中装配 KimiSwarmService 与 StateSync / RPC
function useKimiSwarm(): KimiSwarmService; // 挂载 Swarm 钩子并返回当前会话的 KimiSwarmService
function useAgentSwarmTool(): void; // 注册 AgentSwarm 工具并启用独占批检查
```

```ts
class UiKimiSwarmService {
  readonly currentSession: ComputedRef<UiKimiSwarmSession | undefined>;
  forSession(sessionId: string): UiKimiSwarmSession | undefined;
  openInspector(sessionId: string, agentId: string, title?: string): void;
  openTasksPanel(): void;
}

class SubagentInspectorTabDescriptor extends TabDescriptor {
  readonly agentId: string;
  readonly sessionId: string;
  readonly title?: string;
}

class AgentSwarmProgressEstimator {
  syncSnapshot(members: readonly SwarmMemberSnapshot[], nowMs: number): void;
  estimateDisplayTicks(memberKey: string, phase: SwarmMemberPhase, capacityTicks: number, nowMs: number): number;
}

function useKimiSwarmWorkbench(): void; // 注册 Swarm / Agent 卡片、子代理编辑器标签页、任务面板与状态栏集成
```
