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
  listInbox(callerName: string, options?: { readonly limit?: number; readonly includeRead?: boolean }): Promise<readonly TowerInboxItem[]>; // peeks inbox without marking read
  ackInbox(callerName: string, messageIds: readonly string[]): Promise<{ readonly remaining: number }>; // marks specific inbox messages as read
  completeMission(caller: {...}, input: {...}): Promise<string>;
  submitReview(caller: {...}, input: {...}): Promise<string>;
  fileFinding(callerName: string, input: {...}): Promise<string>;
  rebaseMission(missionId: string, getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown"): Promise<string>;
  mergeBranch(branch: string, getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown"): Promise<string>;
  teardown(options: {...}, isAgentRunning: (agentId: KimiSubagentId) => boolean): Promise<string>;
  readStructuredMissions(options: { readonly callerName: string; readonly includeClosed?: boolean }): Promise<{...}>;
  readStructuredGate(options: { readonly missionId?: string; readonly getWorkerStatus: ... }): Promise<...>;
  readStructuredStatus(options: { readonly callerName: string; readonly active: boolean; readonly includeClosed?: boolean; readonly getWorkerStatus: ... }): Promise<{...}>;
}

class TowerSlashCommand extends BuiltinSlashCommand {}

const useKimiTowerWorkerProfile: () => void; // registers Tower worker subagent profile
const useKimiTowerSwarmMutualExclusion: () => void; // automatically exits Tower mode when entering Swarm mode
const useKimiTowerBeforeSubagentRunHook: () => void; // registers subagent pre-run guard hook
const useKimiTowerSetupSubagentHook: () => void; // registers Tower worker subagent scope setup hook
const useKimiTowerSlashCommand: () => void; // registers /tower slash command
const useKimiTowerStateSync: () => void; // registers Tower StateSync contract
const useKimiTowerRpc: () => void; // registers Tower RPC contract
const useKimiTowerMainTools: () => void; // registers Tower main tools while Tower mode is active
const useKimiTowerPrepareMessagesHook: () => void; // injects Tower turn reminders on ModelInput.hooks.build
const useKimiTowerToolExecuteHook: () => void; // enforces main Tower tool guards on ToolCallService.hooks.execute
```

```ts
// @harness/kimi-tower/ui, @harness/kimi-tower/workbench
class UiKimiTowerService { // provided in chat scopes
  readonly towerMode: ComputedRef<TowerModeState>;
  setTowerMode(active: boolean, base?: string): Promise<TowerModeState>;
  getTowerStatus(): Promise<string>;
  toggleMode(): void;
}
const useKimiTowerComposerSlot: () => void; // registers UiKimiTowerService and Tower composer badge slot in the current chat scope
const useKimiTowerStatusBar: () => void; // registers Tower mode status bar item
const useKimiToggleTowerCommand: () => void; // registers Toggle Tower mode command
```
