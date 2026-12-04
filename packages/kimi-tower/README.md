```ts
class KimiTowerService {
  readonly sessionId: string;
  readonly modeHost: SyncedValueHost<TowerModeState>;
  readonly isActive: boolean;
  enter(base?: string): Promise<TowerModeState>;
  exit(): TowerModeState;
  refreshStatus(): Promise<void>;
  mountAgentHooks(): void;
  spawnRosterAgent(input: {...}): Promise<string>;
}

class TowerStore {
  static open(cwd: string): Promise<TowerStore>;
  init(input: { readonly base?: string; readonly sessionId: string }): Promise<string>;
  plan(missionsInput: readonly {...}[]): Promise<string>;
  patchMission(caller: {...}, patch: {...}): Promise<string>;
  sendInbox(input: {...}): Promise<{...}>;
  readInbox(callerName: string, options?: { readonly limit?: number; readonly includeRead?: boolean }): Promise<{...}>;
  completeMission(caller: {...}, input: {...}): Promise<string>;
  submitReview(caller: {...}, input: {...}): Promise<string>;
  fileFinding(callerName: string, input: {...}): Promise<string>;
  rebaseMission(missionId: string, getWorkerStatus: (agentId: string) => "idle" | "busy" | "unknown"): Promise<string>;
  mergeBranch(branch: string, getWorkerStatus: (agentId: string) => "idle" | "busy" | "unknown"): Promise<string>;
  teardown(options: {...}, isAgentRunning: (agentId: string) => boolean): Promise<string>;
}

class TowerSlashCommand extends BuiltinSlashCommand {}

function useKimiTowerHandlers(): void; // 在 SessionManager 中装配 KimiTowerService 与 StateSync / RPC
function useKimiTower(): KimiTowerService; // 挂载 Tower 钩子与 13 个 Tower 工具集
```

```ts
// @harness/kimi-tower/ui, @harness/kimi-tower/workbench
class UiKimiTowerService {
  readonly currentSession: ComputedRef<UiKimiTowerSessionState | undefined>;
  forSession(sessionId: string): UiKimiTowerSessionState;
}
function useKimiTowerWorkbench(): void;
```
