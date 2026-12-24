```ts
class KimiPlanService {
  readonly active: SyncedValueHost<boolean>;
  readonly planId: ComputedRef<string | undefined>;
  readonly planFilePath: string | undefined;
  enter(): void;
  exit(): void;
  clear(): void;
  readPlanContent(): string;
  isPlanFile(targetPath: string): boolean;
}

const useKimiPlanSlashCommand: () => void; // registers /plan command
const useKimiPlanStateSync: () => void; // registers Plan StateSync contract
const useKimiPlanRpc: () => void; // registers Plan RPC contract
const useExitPlanModeTool: () => void; // registers ExitPlanMode tool
const useKimiPlanPrepareMessagesHook: () => void; // injects plan mode reminders on AgentLoop.hooks.prepareMessages
const useKimiPlanToolExecuteHook: () => void; // enforces plan-mode tool guards on ToolCallService.hooks.execute
```

```ts
// @harness/kimi-plan/ui & ./workbench
class UiKimiPlanService { // provided in chat scopes
  readonly active: ComputedRef<boolean | undefined>;
  setActive(active: boolean): Promise<void>;
}
const useKimiPlanComposerSlot: () => void; // registers UiKimiPlanService in chat scopes and Plan composer toggle badge
```
