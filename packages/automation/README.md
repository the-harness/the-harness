```ts
// @harness/automation
// Extensible: subclass with @variant("<author>:<package>:<name>") for persisted automation state.
abstract class AutomationState extends ExtensibleVariants {
  abstract readonly label: string;
}

class AutomationService {
  readonly itemsHost: SyncedArrayHost<AutomationSnapshot>;
  readonly activeRunsHost: SyncedArrayHost<AutomationRunInfo>;
  useAutomation(definition: AutomationDefinition): () => void; // Registers an automation in the current EffectScope
  useAutomationState<T extends AutomationState>(initial: () => T): Ref<T>; // Persists and restores ExtensibleVariants state for the current automation
  useCron(options: CronScheduleOptions, fn: (signal: AbortSignal) => Promise<void> | void): () => void; // Registers a persistent/periodic schedule inside the current automation scope
  useAt(getTimestamp: () => number | undefined, fn: (signal: AbortSignal) => Promise<void> | void): () => void; // Registers a reactive timestamp wakeup inside the current automation scope
  runAutomation(options: RunAutomationOptions, fn: (signal: AbortSignal) => Promise<void> | void): Promise<AutomationRunInfo>; // Executes and records a tracked run under JobService
  setEnabled(id: string, enabled: boolean): void;
  trigger(id: string, payload?: unknown): Promise<{ readonly runId: string }>;
  cancelRun(runId: string): Promise<boolean>;
  resetState(id: string): void;
  listRuns(query?: { readonly automationId?: string; readonly status?: string; readonly beforeStartedAt?: number; readonly limit?: number }): Promise<AutomationRunInfo[]>;
  readRunLog(runId: string, tailLines?: number): Promise<string>;
  reloadDirectory(): Promise<void>;
}

function defineAutomation(definition: AutomationDefinition): AutomationDefinition;
function useAutomation(definition: AutomationDefinition): () => void;
function useAutomationState<T extends AutomationState>(initial: () => T): Ref<T>;
function useCron(options: CronScheduleOptions, fn: (signal: AbortSignal) => Promise<void> | void): () => void;
function useAt(getTimestamp: () => number | undefined, fn: (signal: AbortSignal) => Promise<void> | void): () => void;
function runAutomation(options: RunAutomationOptions, fn: (signal: AbortSignal) => Promise<void> | void): Promise<AutomationRunInfo>;
function logAutomation(message: string): void; // Appends a timestamped line to the current run's .log file

// @harness/automation/contract
const AutomationStateSyncContract: StateSyncContract<{
  readonly items: StateSyncArrayEndpoint<z.ZodType<AutomationSnapshot>, false>;
  readonly activeRuns: StateSyncArrayEndpoint<z.ZodType<AutomationRunInfo>, false>;
}>;
const AutomationRpcContract: RpcContract<{
  setEnabled: { readonly id: string; readonly enabled: boolean } => void;
  trigger: { readonly id: string; readonly payload?: unknown } => { readonly runId: string };
  cancelRun: { readonly runId: string } => boolean;
  resetState: { readonly id: string } => void;
  listRuns: { readonly automationId?: string; readonly status?: string; readonly beforeStartedAt?: number; readonly limit?: number } => AutomationRunInfo[];
}>;

// @harness/automation/setups
function useAutomationStateSyncHandlers(): void;
function useAutomationRpcHandlers(): void;
function useAutomationModule(path: OsFsPath): void;
function useAutomationDirectory(dir: OsFsPath): void;
function useAutomationSkill(options?: { readonly automationsDir?: string }): void;

// @harness/automation/ptc
function useAutomationPtcNamespace(): void;

// @harness/automation/ui
class UiAutomationService {
  readonly synced: ComputedRef<boolean>;
  readonly items: ComputedRef<readonly AutomationSnapshot[]>;
  readonly activeRuns: ComputedRef<readonly AutomationRunInfo[]>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  trigger(id: string, payload?: unknown): Promise<{ readonly runId: string }>;
  cancelRun(runId: string): Promise<boolean>;
  resetState(id: string): Promise<void>;
  listRuns(query?: { readonly automationId?: string; readonly status?: string; readonly beforeStartedAt?: number; readonly limit?: number }): Promise<AutomationRunInfo[]>;
}

// @harness/automation/workbench
const useAutomationPanel: () => void;
const useAutomationCommands: () => void;
const useAutomationStatusBar: () => void;
```
