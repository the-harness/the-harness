```ts
class KimiTowerService {
  readonly sessionId: SessionId;
  readonly modeHost: SyncedValueHost<TowerModeState>;
  readonly isActive: ComputedRef<boolean>;
  enter(base?: string): Promise<TowerModeState>;
  exit(): TowerModeState;
  refreshStatus(): Promise<void>;
  readStatus(): Promise<string>;
  teardown(options?: { readonly force?: boolean; readonly dryRun?: boolean }): Promise<string>;
  spawnRosterAgent(input: {...}): Promise<string>;
}

class TowerStore {
  static open(cwd: string): Promise<TowerStore>;
  init(input: { readonly base?: string; readonly sessionId: SessionId }): Promise<string>;
  plan(missionsInput: readonly {...}[]): Promise<string>;
  patchMission(caller: {...}, patch: {...}): Promise<string>;
  sendInbox(input: {...}): Promise<{...}>;
  readInbox(callerName: string, options?: { readonly limit?: number; readonly includeRead?: boolean }): Promise<{...}>;
  completeMission(caller: {...}, input: {...}): Promise<string>;
  submitReview(caller: {...}, input: {...}): Promise<string>;
  fileFinding(callerName: string, input: {...}): Promise<string>;
  rebaseMission(missionId: string, getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown"): Promise<string>;
  mergeBranch(branch: string, getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown"): Promise<string>;
  teardown(options: {...}, isAgentRunning: (agentId: KimiSubagentId) => boolean): Promise<string>;
}

class TowerSlashCommand extends BuiltinSlashCommand {}

const useKimiTowerWorkerProfile: () => void; // registers Tower worker subagent profile
const useKimiTowerSwarmMutualExclusion: () => void; // automatically exits Tower mode when entering Swarm mode
const useKimiTowerBeforeSubagentRunHook: () => void; // registers subagent pre-run guard hook
const useKimiTowerSetupSubagentHook: () => void; // registers Tower worker subagent scope setup hook
const useKimiTowerSlashCommand: () => void; // registers /tower slash command
const useKimiTowerStateSync: () => void; // registers Tower StateSync contract
const useKimiTowerRpc: () => void; // registers Tower RPC contract
const useKimiTowerAgentHooks: () => void; // attaches Tower hooks and on-demand toolset
```

```ts
// @harness/kimi-tower/ui, @harness/kimi-tower/workbench
class UiKimiTowerService {
  readonly currentSession: ComputedRef<UiKimiTowerSessionState | undefined>;
  forSession(sessionId: SessionId): UiKimiTowerSessionState;
  toggleMode(): void;
}
const useKimiTowerComposerSlot: () => void; // registers Tower composer badge slot
const useKimiToggleTowerCommand: () => void; // registers Toggle Tower mode command
```
